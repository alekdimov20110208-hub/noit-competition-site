-- SPDX-License-Identifier: GPL-3.0-only
-- NOIT-03B2C1: local synthetic request-only access. No person/publication/counts.
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$ BEGIN
 IF current_user<>'budograph_migrator' OR session_user<>'postgres' OR current_database()<>'postgres' THEN
  RAISE EXCEPTION 'Verified isolated migrator identity required.';
 END IF;
END $$;

ALTER TABLE public.portal_event_state
 ADD COLUMN public_entry_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN source_event_version INTEGER CHECK(source_event_version BETWEEN 1 AND 2147483646),
 ADD COLUMN source_program_revision INTEGER CHECK(source_program_revision BETWEEN 1 AND 2147483646),
 ADD COLUMN public_info JSONB CHECK(public_info IS NULL OR (jsonb_typeof(public_info)='object' AND octet_length(public_info::text)<=16384)),
 ADD COLUMN group_display JSONB CHECK(group_display IS NULL OR (jsonb_typeof(group_display)='array' AND jsonb_array_length(group_display) BETWEEN 1 AND 2)),
 ADD CONSTRAINT portal_public_complete CHECK(NOT public_entry_enabled OR
  (source_event_version IS NOT NULL AND source_program_revision IS NOT NULL AND public_info IS NOT NULL AND group_display IS NOT NULL));
ALTER TABLE public.portal_registration ADD COLUMN privacy_expires_at TIMESTAMPTZ CHECK(isfinite(privacy_expires_at));

CREATE TABLE public.portal_access (
 id UUID PRIMARY KEY,
 event_id UUID NOT NULL,
 request_id UUID NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('CODE','SESSION')),
 token_hash TEXT NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 created_at TIMESTAMPTZ NOT NULL CHECK(isfinite(created_at)),
 -- An Event shortening may legitimately expire an already-issued row before
 -- its original issue instant. Issuers separately require a future deadline.
 expires_at TIMESTAMPTZ NOT NULL CHECK(isfinite(expires_at)),
 revoked_at TIMESTAMPTZ CHECK(isfinite(revoked_at) AND revoked_at>=created_at),
 version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483646),
 parent_code_id UUID,
 parent_kind TEXT,
 last_refreshed_at TIMESTAMPTZ,
 absolute_expires_at TIMESTAMPTZ,
 UNIQUE(event_id,id), UNIQUE(event_id,id,kind), UNIQUE(event_id,id,request_id,kind),
 FOREIGN KEY(event_id,request_id) REFERENCES public.portal_registration(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(event_id,parent_code_id,request_id,parent_kind) REFERENCES public.portal_access(event_id,id,request_id,kind) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK((kind='CODE' AND parent_code_id IS NULL AND parent_kind IS NULL AND last_refreshed_at IS NULL AND absolute_expires_at IS NULL)
  OR (kind='SESSION' AND parent_code_id IS NOT NULL AND parent_kind IS NOT DISTINCT FROM 'CODE'
   AND last_refreshed_at IS NOT NULL AND isfinite(last_refreshed_at) AND last_refreshed_at>=created_at
   AND absolute_expires_at IS NOT NULL AND isfinite(absolute_expires_at)
   AND absolute_expires_at>created_at AND absolute_expires_at<=created_at+interval '8 hours'
   AND last_refreshed_at<absolute_expires_at AND expires_at<=absolute_expires_at))
);
CREATE INDEX portal_access_parent ON public.portal_access(event_id,parent_code_id,id);
CREATE INDEX portal_access_root ON public.portal_access(event_id,request_id,kind,id);
CREATE INDEX portal_access_expiry ON public.portal_access(expires_at,id);

CREATE TABLE public.portal_control_command (
 event_id UUID NOT NULL REFERENCES public.portal_event_state(event_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 id UUID NOT NULL,
 actor_kind TEXT NOT NULL CHECK(actor_kind IN ('ORGANIZER','SESSION')),
 actor_member_id UUID,
 actor_session_id UUID,
 actor_session_kind TEXT,
 operation_kind TEXT NOT NULL CHECK(operation_kind IN ('CONFIGURE','AVAILABILITY','REFRESH','LOGOUT','REVOKE_ACCESS')),
 operation_key UUID NOT NULL,
 fingerprint TEXT NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
 effect JSONB NOT NULL CHECK(jsonb_typeof(effect)='object' AND octet_length(effect::text)<=1024),
 created_at TIMESTAMPTZ NOT NULL CHECK(isfinite(created_at)),
 PRIMARY KEY(event_id,id),
 FOREIGN KEY(event_id,actor_member_id) REFERENCES public.event_member(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(event_id,actor_session_id,actor_session_kind) REFERENCES public.portal_access(event_id,id,kind) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK((actor_kind='ORGANIZER' AND actor_member_id IS NOT NULL AND actor_session_id IS NULL AND actor_session_kind IS NULL
   AND operation_kind IN ('CONFIGURE','AVAILABILITY','REVOKE_ACCESS'))
  OR (actor_kind='SESSION' AND actor_member_id IS NULL AND actor_session_id IS NOT NULL
   AND actor_session_kind IS NOT DISTINCT FROM 'SESSION' AND operation_kind IN ('REFRESH','LOGOUT')))
);
CREATE UNIQUE INDEX portal_control_member_key ON public.portal_control_command(event_id,actor_member_id,operation_kind,operation_key) WHERE actor_member_id IS NOT NULL;
CREATE UNIQUE INDEX portal_control_session_key ON public.portal_control_command(event_id,actor_session_id,operation_kind,operation_key) WHERE actor_session_id IS NOT NULL;
CREATE TRIGGER portal_control_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.portal_control_command
 FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation();

CREATE TABLE budograph_private.portal_rate_window (
 key_hash TEXT PRIMARY KEY CHECK(key_hash ~ '^[a-f0-9]{64}$'),
 scope TEXT NOT NULL CHECK(scope IN ('START15','START24','MUTATION','READ_SESSION','READ_EVENT')),
 samples TIMESTAMPTZ[] NOT NULL CHECK(array_ndims(samples)=1 AND array_lower(samples,1)=1
  AND cardinality(samples) BETWEEN 1 AND 3000 AND array_position(samples,NULL) IS NULL),
 expires_at TIMESTAMPTZ NOT NULL CHECK(isfinite(expires_at))
);
CREATE INDEX portal_rate_expiry ON budograph_private.portal_rate_window(expires_at,key_hash);
ALTER TABLE public.portal_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_control_command ENABLE ROW LEVEL SECURITY;
ALTER TABLE budograph_private.portal_rate_window ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_access,public.portal_control_command,budograph_private.portal_rate_window FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;

CREATE FUNCTION budograph_private.portal_fail(p_code TEXT,p_status INTEGER) RETURNS VOID
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 RAISE EXCEPTION USING ERRCODE='P0021',MESSAGE=p_code,DETAIL=p_status::text;
END $$;

CREATE FUNCTION budograph_private.portal_event_lock(p_event UUID) RETURNS public.event
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE e public.event;
BEGIN
 SELECT * INTO e FROM public.event WHERE id=p_event FOR UPDATE;
 IF NOT FOUND OR e.archived_at IS NOT NULL THEN PERFORM budograph_private.portal_fail('ACCESS_UNAVAILABLE',401); END IF;
 RETURN e;
END $$;

CREATE FUNCTION budograph_private.portal_member_lock(p_event UUID,p_user TEXT) RETURNS UUID
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID;
BEGIN
 SELECT m.id INTO mid FROM public.event_member m JOIN public."user" u ON u.id=m.user_id
  WHERE m.event_id=p_event AND m.user_id=p_user AND m.active AND m.deactivated_at IS NULL
   AND m.access_role='ORGANIZER' AND u.active FOR SHARE OF m,u;
 IF mid IS NULL THEN PERFORM budograph_private.portal_fail('ORGANIZER_REQUIRED',403); END IF;
 RETURN mid;
END $$;

CREATE FUNCTION budograph_private.portal_event_deadline(p_event UUID) RETURNS TIMESTAMPTZ
LANGUAGE SQL STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ((e.end_date+1)::timestamp AT TIME ZONE e.timezone)+interval '168 hours' FROM public.event e WHERE e.id=p_event
$$;

CREATE FUNCTION budograph_private.portal_control_replay(p_event UUID,p_member UUID,p_session UUID,p_kind TEXT,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.portal_control_command;
BEGIN
 IF p_key IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 SELECT * INTO r FROM public.portal_control_command c WHERE c.event_id=p_event AND c.operation_kind=p_kind AND c.operation_key=p_key
  AND ((p_member IS NOT NULL AND c.actor_member_id=p_member) OR (p_session IS NOT NULL AND c.actor_session_id=p_session));
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.fingerprint<>p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409); END IF;
 RETURN r.effect||jsonb_build_object('replayed',true);
END $$;

CREATE FUNCTION budograph_private.portal_control_save(p_event UUID,p_member UUID,p_session UUID,p_kind TEXT,p_key UUID,p_fingerprint TEXT,p_effect JSONB) RETURNS JSONB
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 INSERT INTO public.portal_control_command(event_id,id,actor_kind,actor_member_id,actor_session_id,actor_session_kind,operation_kind,operation_key,fingerprint,effect,created_at)
 VALUES(p_event,gen_random_uuid(),CASE WHEN p_member IS NOT NULL THEN 'ORGANIZER' ELSE 'SESSION' END,p_member,p_session,
  CASE WHEN p_session IS NOT NULL THEN 'SESSION' ELSE NULL END,p_kind,p_key,p_fingerprint,p_effect,clock_timestamp());
 RETURN p_effect||jsonb_build_object('replayed',false);
END $$;

CREATE FUNCTION budograph_private.portal_clean_text(p_value TEXT,p_max INTEGER) RETURNS BOOLEAN
LANGUAGE SQL IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p_value IS NOT NULL AND length(p_value) BETWEEN 1 AND p_max AND octet_length(p_value)<=p_max*4
  AND p_value=btrim(p_value) AND p_value=normalize(p_value,NFC)
  AND p_value !~ '[[:cntrl:]]' AND p_value !~ U&'[\007F-\009F]'
$$;

CREATE FUNCTION budograph_private.portal_configuration_check(p_event UUID,p_config JSONB,p_info JSONB,p_display JSONB) RETURNS VOID
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE e public.event; doc JSONB; b JSONB; item JSONB; g JSONB; c JSONB; k TEXT; gid UUID; ids UUID[]; seen UUID[]:=ARRAY[]::UUID[]; start_at TIMESTAMPTZ; end_at TIMESTAMPTZ;
BEGIN
 SELECT * INTO e FROM public.event WHERE id=p_event;
 SELECT document INTO doc FROM public.seminar_program WHERE event_id=p_event;
 IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' OR NOT(p_config ?& ARRAY['block','allowedGroupIds','fieldPolicy','disciplineKey'])
  OR p_config-ARRAY['block','allowedGroupIds','fieldPolicy','disciplineKey']<>'{}'::jsonb
  OR octet_length(p_config::text)+coalesce(octet_length(p_info::text),0)+coalesce(octet_length(p_display::text),0)>16384
  OR jsonb_typeof(p_config->'allowedGroupIds') IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_config->'allowedGroupIds') NOT BETWEEN 1 AND 2
  OR jsonb_typeof(p_config->'fieldPolicy') IS DISTINCT FROM 'object'
  OR NOT(p_config->'fieldPolicy' ?& ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment'])
  OR (p_config->'fieldPolicy')-ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment']<>'{}'::jsonb THEN
  PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
 END IF;
 FOREACH k IN ARRAY ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment'] LOOP
  IF jsonb_typeof(p_config->'fieldPolicy'->k) IS DISTINCT FROM 'boolean' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 END LOOP;
 IF p_config->'disciplineKey'<>'null'::jsonb AND (jsonb_typeof(p_config->'disciplineKey') IS DISTINCT FROM 'string'
  OR length(p_config->>'disciplineKey')>64 OR p_config->>'disciplineKey' !~ '^[a-z0-9]+(-[a-z0-9]+)*$') THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 b:=p_config->'block';
 IF jsonb_typeof(b) IS DISTINCT FROM 'object' OR NOT(b ?& ARRAY['id','startAt','endAt','label'])
  OR b-ARRAY['id','startAt','endAt','label']<>'{}'::jsonb OR NOT budograph_private.portal_clean_text(b->>'label',120) THEN
  PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
 END IF;
 PERFORM (b->>'id')::uuid; start_at:=(b->>'startAt')::timestamptz;end_at:=(b->>'endAt')::timestamptz;
 IF start_at IS NULL OR end_at IS NULL OR NOT isfinite(start_at) OR NOT isfinite(end_at) OR start_at>=end_at
  OR (start_at AT TIME ZONE e.timezone)::date<e.start_date OR ((end_at-interval '1 microsecond') AT TIME ZONE e.timezone)::date>e.end_date THEN
  PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400);
 END IF;
 SELECT array_agg(value::uuid ORDER BY value::uuid) INTO ids FROM jsonb_array_elements_text(p_config->'allowedGroupIds');
 IF (SELECT count(DISTINCT value) FROM unnest(ids) value)<>cardinality(ids)
  OR jsonb_typeof(doc->'groups') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'groups')<>cardinality(ids)
  OR jsonb_typeof(doc->'sessions') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'sessions')>6 THEN
  PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400);
 END IF;
 FOR g IN SELECT value FROM jsonb_array_elements(doc->'groups') LOOP
  IF NOT((g->>'id')::uuid=ANY(ids)) OR g->'clubId' IS NULL OR g->'clubId'='null'::jsonb
   OR g->'compositionConfirmed' IS DISTINCT FROM 'true'::jsonb THEN PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400); END IF;
  SELECT value INTO c FROM jsonb_array_elements(doc->'clubs') WHERE value->>'id'=g->>'clubId';
  IF c IS NULL OR c->>'confirmation' IS DISTINCT FROM 'confirmed' THEN PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400); END IF;
 END LOOP;
 FOR item IN SELECT value FROM jsonb_array_elements(doc->'sessions') LOOP
  IF (item->>'startLocal')::timestamp AT TIME ZONE e.timezone<start_at
   OR (item->>'endLocal')::timestamp AT TIME ZONE e.timezone>end_at
   OR (item->>'startLocal')::timestamp>=(item->>'endLocal')::timestamp
   OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(item->'groupIds') x WHERE NOT(x.value::uuid=ANY(ids))) THEN
   PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400);
  END IF;
 END LOOP;
 IF jsonb_typeof(p_info) IS DISTINCT FROM 'object' OR NOT(p_info ?& ARRAY['eventName','startDate','endDate','timeZone','place','disciplineLabel','clubs','noticeText'])
  OR p_info-ARRAY['eventName','startDate','endDate','timeZone','place','disciplineLabel','clubs','noticeText']<>'{}'::jsonb
  OR p_info->>'eventName' IS DISTINCT FROM e.name OR p_info->>'startDate' IS DISTINCT FROM to_char(e.start_date,'YYYY-MM-DD')
  OR p_info->>'endDate' IS DISTINCT FROM to_char(e.end_date,'YYYY-MM-DD') OR p_info->>'timeZone' IS DISTINCT FROM e.timezone
  OR NOT budograph_private.portal_clean_text(p_info->>'noticeText',2000)
  OR jsonb_typeof(p_info->'clubs') IS DISTINCT FROM 'array' OR jsonb_array_length(p_info->'clubs') NOT BETWEEN 1 AND 2 THEN
  PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
 END IF;
 FOREACH k IN ARRAY ARRAY['place','disciplineLabel'] LOOP
  IF p_info->k<>'null'::jsonb AND (jsonb_typeof(p_info->k) IS DISTINCT FROM 'string' OR
    NOT budograph_private.portal_clean_text(p_info->>k,CASE k WHEN 'place' THEN 240 ELSE 120 END)) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 END LOOP;
 FOR item IN SELECT value FROM jsonb_array_elements(p_info->'clubs') LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT(item ?& ARRAY['id','label']) OR item-ARRAY['id','label']<>'{}'::jsonb
   OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(doc->'clubs') cl WHERE cl.value->>'id'=item->>'id'
     AND cl.value->>'label'=item->>'label' AND cl.value->>'confirmation'='confirmed'
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(doc->'groups') gr WHERE gr.value->>'clubId'=item->>'id')) THEN
   PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
  END IF;
 END LOOP;
 IF jsonb_typeof(p_display) IS DISTINCT FROM 'array' OR jsonb_array_length(p_display)<>cardinality(ids) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_display) LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT(item ?& ARRAY['groupId','publicName','description','eligibilityText'])
   OR item-ARRAY['groupId','publicName','description','eligibilityText']<>'{}'::jsonb
   OR NOT budograph_private.portal_clean_text(item->>'publicName',120) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
  gid:=(item->>'groupId')::uuid;
  IF gid IS NULL OR NOT(gid=ANY(ids)) OR gid=ANY(seen) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
  seen:=array_append(seen,gid);
  FOREACH k IN ARRAY ARRAY['description','eligibilityText'] LOOP
   IF item->k<>'null'::jsonb AND (jsonb_typeof(item->k) IS DISTINCT FROM 'string' OR NOT budograph_private.portal_clean_text(item->>k,240)) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
  END LOOP;
 END LOOP;
END $$;

CREATE FUNCTION budograph_private.portal_access_state(p_event UUID,p_hash TEXT,p_lock BOOLEAN) RETURNS JSONB
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE sid UUID;cid UUID;rid UUID;v JSONB;stamp TIMESTAMPTZ:=clock_timestamp();
BEGIN
 IF p_lock THEN
  PERFORM budograph_private.portal_event_lock(p_event);
  PERFORM 1 FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
  SELECT s.id,s.parent_code_id,s.request_id INTO sid,cid,rid FROM public.portal_access s WHERE s.event_id=p_event AND s.kind='SESSION' AND s.token_hash=p_hash;
  IF sid IS NULL THEN PERFORM budograph_private.portal_fail('ACCESS_UNAVAILABLE',401); END IF;
  PERFORM 1 FROM public.portal_registration WHERE event_id=p_event AND id=rid FOR UPDATE;
  PERFORM 1 FROM public.portal_access WHERE event_id=p_event AND id=cid FOR UPDATE;
  PERFORM 1 FROM public.portal_access WHERE event_id=p_event AND id=sid FOR UPDATE;
 END IF;
 SELECT jsonb_build_object('requestId',r.id,'requestVersion',r.version,'codeId',c.id,'codeVersion',c.version,
   'sessionId',s.id,'sessionVersion',s.version,'workflow',r.workflow,'latestRevision',r.latest_revision,
   'absoluteExpiresAt',s.absolute_expires_at,'cookieExpiresAt',least(s.expires_at,s.absolute_expires_at,c.expires_at,r.privacy_expires_at,
     ((e.end_date+1)::timestamp AT TIME ZONE e.timezone)+interval '168 hours'),
   'expiresAt',least(s.expires_at,s.absolute_expires_at,s.last_refreshed_at+interval '30 minutes',c.expires_at,r.privacy_expires_at,
     ((e.end_date+1)::timestamp AT TIME ZONE e.timezone)+interval '168 hours')) INTO v
 FROM public.portal_access s JOIN public.portal_access c ON c.event_id=s.event_id AND c.id=s.parent_code_id AND c.kind='CODE' AND c.request_id=s.request_id
 JOIN public.portal_registration r ON r.event_id=s.event_id AND r.id=s.request_id JOIN public.event e ON e.id=s.event_id
 WHERE s.event_id=p_event AND s.token_hash=p_hash AND s.kind='SESSION' AND s.revoked_at IS NULL AND c.revoked_at IS NULL AND e.archived_at IS NULL
  AND s.created_at<=stamp AND s.last_refreshed_at<=stamp AND c.created_at<=stamp AND r.privacy_expires_at>stamp
  AND least(s.expires_at,s.absolute_expires_at,s.last_refreshed_at+interval '30 minutes',c.expires_at,
   ((e.end_date+1)::timestamp AT TIME ZONE e.timezone)+interval '168 hours')>stamp;
 IF v IS NULL THEN PERFORM budograph_private.portal_fail('ACCESS_UNAVAILABLE',401); END IF;
 RETURN v;
END $$;

CREATE FUNCTION budograph_private.portal_configure(p_event UUID,p_user TEXT,p_expected INTEGER,p_event_version INTEGER,p_program_revision INTEGER,p_config JSONB,p_info JSONB,p_display JSONB,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e public.event;mid UUID;r public.portal_event_state;pr INTEGER;v INTEGER;replay JSONB;ids UUID[];
BEGIN
 e:=budograph_private.portal_event_lock(p_event);mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT * INTO r FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 replay:=budograph_private.portal_control_replay(p_event,mid,NULL,'CONFIGURE',p_key,p_fingerprint);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 IF r.event_id IS NULL THEN
  IF p_expected IS NOT NULL THEN PERFORM budograph_private.portal_fail('STALE_CONFIG',409); END IF;v:=1;
 ELSE
  IF r.config_version IS DISTINCT FROM p_expected THEN PERFORM budograph_private.portal_fail('STALE_CONFIG',409); END IF;
  IF r.config_version>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;v:=r.config_version+1;
 END IF;
 SELECT revision INTO pr FROM public.seminar_program WHERE event_id=p_event;
 IF e.version IS DISTINCT FROM p_event_version OR pr IS NULL OR pr IS DISTINCT FROM p_program_revision THEN PERFORM budograph_private.portal_fail('CONFIG_REFRESH_REQUIRED',409); END IF;
 PERFORM budograph_private.portal_configuration_check(p_event,p_config,p_info,p_display);
 SELECT array_agg(value::uuid ORDER BY value::uuid) INTO ids FROM jsonb_array_elements_text(p_config->'allowedGroupIds');
 INSERT INTO public.portal_event_state(event_id,config_version,availability,attendance_mode,block_id,block_start_at,block_end_at,block_label,allowed_group_ids,field_policy,discipline_key,request_epoch,attendance_epoch,
  public_entry_enabled,source_event_version,source_program_revision,public_info,group_display)
 VALUES(p_event,v,'CLOSED','MANUAL',(p_config->'block'->>'id')::uuid,(p_config->'block'->>'startAt')::timestamptz,(p_config->'block'->>'endAt')::timestamptz,p_config->'block'->>'label',ids,p_config->'fieldPolicy',p_config->>'disciplineKey',1,1,
  FALSE,e.version,pr,p_info,p_display)
 ON CONFLICT(event_id) DO UPDATE SET config_version=v,availability='CLOSED',block_id=EXCLUDED.block_id,block_start_at=EXCLUDED.block_start_at,block_end_at=EXCLUDED.block_end_at,
  block_label=EXCLUDED.block_label,allowed_group_ids=EXCLUDED.allowed_group_ids,field_policy=EXCLUDED.field_policy,discipline_key=EXCLUDED.discipline_key,
  public_entry_enabled=FALSE,source_event_version=e.version,source_program_revision=pr,public_info=p_info,group_display=p_display;
 RETURN budograph_private.portal_control_save(p_event,mid,NULL,'CONFIGURE',p_key,p_fingerprint,jsonb_build_object('configVersion',v,'availability','CLOSED','publicEntryEnabled',false));
END $$;

CREATE FUNCTION budograph_private.portal_set_availability(p_event UUID,p_user TEXT,p_expected INTEGER,p_availability TEXT,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e public.event;mid UUID;r public.portal_event_state;pr INTEGER;replay JSONB;
BEGIN
 e:=budograph_private.portal_event_lock(p_event);mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT * INTO r FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 IF r.event_id IS NULL THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
 replay:=budograph_private.portal_control_replay(p_event,mid,NULL,'AVAILABILITY',p_key,p_fingerprint);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 IF p_availability IS NULL OR p_availability NOT IN ('OPEN','PAUSED','CLOSED') THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 IF r.config_version IS DISTINCT FROM p_expected THEN PERFORM budograph_private.portal_fail('STALE_CONFIG',409); END IF;
 IF r.config_version>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;
 IF p_availability='OPEN' THEN
  SELECT revision INTO pr FROM public.seminar_program WHERE event_id=p_event;
  IF r.source_event_version IS DISTINCT FROM e.version OR r.source_program_revision IS DISTINCT FROM pr OR r.public_info IS NULL OR r.group_display IS NULL THEN
   PERFORM budograph_private.portal_fail('CONFIG_REFRESH_REQUIRED',409);
  END IF;
 END IF;
 UPDATE public.portal_event_state SET config_version=config_version+1,availability=p_availability,
  public_entry_enabled=public_entry_enabled OR p_availability='OPEN' WHERE event_id=p_event;
 RETURN budograph_private.portal_control_save(p_event,mid,NULL,'AVAILABILITY',p_key,p_fingerprint,
  jsonb_build_object('configVersion',r.config_version+1,'availability',p_availability,'publicEntryEnabled',r.public_entry_enabled OR p_availability='OPEN'));
END $$;

CREATE FUNCTION budograph_private.portal_require_open(p_event UUID,p_expected INTEGER) RETURNS public.portal_event_state
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.portal_event_state;e public.event;pr INTEGER;
BEGIN
 SELECT * INTO r FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 SELECT * INTO e FROM public.event WHERE id=p_event;
 IF r.event_id IS NULL OR NOT r.public_entry_enabled OR e.archived_at IS NOT NULL THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
 SELECT revision INTO pr FROM public.seminar_program WHERE event_id=p_event;
 IF r.source_event_version IS DISTINCT FROM e.version OR r.source_program_revision IS DISTINCT FROM pr OR r.public_info IS NULL OR r.group_display IS NULL THEN
  PERFORM budograph_private.portal_fail('CONFIG_REFRESH_REQUIRED',409);
 END IF;
 IF r.config_version IS DISTINCT FROM p_expected THEN PERFORM budograph_private.portal_fail('STALE_CONFIG',409); END IF;
 IF r.availability='PAUSED' THEN PERFORM budograph_private.portal_fail('REGISTRATION_PAUSED',409); END IF;
 IF r.availability<>'OPEN' OR budograph_private.portal_event_deadline(p_event)<=clock_timestamp() THEN PERFORM budograph_private.portal_fail('REGISTRATION_CLOSED',409); END IF;
 RETURN r;
END $$;

CREATE FUNCTION budograph_private.portal_start(p_event UUID,p_expected INTEGER,p_root UUID,p_code UUID,p_code_hash TEXT,p_session UUID,p_session_hash TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cfg public.portal_event_state;stamp TIMESTAMPTZ:=clock_timestamp();code_expiry TIMESTAMPTZ;root_expiry TIMESTAMPTZ;session_expiry TIMESTAMPTZ;
BEGIN
 PERFORM budograph_private.portal_event_lock(p_event);cfg:=budograph_private.portal_require_open(p_event,p_expected);
 IF p_root IS NULL OR p_code IS NULL OR p_session IS NULL OR p_code_hash IS NULL OR p_session_hash IS NULL
  OR p_code_hash !~ '^[a-f0-9]{64}$' OR p_session_hash !~ '^[a-f0-9]{64}$' OR p_code_hash=p_session_hash THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 IF cfg.request_epoch>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;
 IF (SELECT count(*) FROM public.portal_registration WHERE event_id=p_event)>=200 THEN PERFORM budograph_private.portal_fail('REQUEST_LIMIT_REACHED',409); END IF;
 code_expiry:=least(stamp+interval '2160 hours',budograph_private.portal_event_deadline(p_event));
 root_expiry:=least(stamp+interval '24 hours',budograph_private.portal_event_deadline(p_event));
 session_expiry:=least(stamp+interval '8 hours',code_expiry,root_expiry);
 INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision,created_at,privacy_expires_at)
  VALUES(p_root,p_event,1,'DRAFT','NONE',stamp,root_expiry);
 INSERT INTO public.portal_access(id,event_id,request_id,kind,token_hash,created_at,expires_at,version)
  VALUES(p_code,p_event,p_root,'CODE',p_code_hash,stamp,code_expiry,1);
 INSERT INTO public.portal_access(id,event_id,request_id,kind,token_hash,created_at,expires_at,version,parent_code_id,parent_kind,last_refreshed_at,absolute_expires_at)
  VALUES(p_session,p_event,p_root,'SESSION',p_session_hash,stamp,session_expiry,1,p_code,'CODE',stamp,stamp+interval '8 hours');
 UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=p_event;
 RETURN budograph_private.portal_access_state(p_event,p_session_hash,FALSE);
END $$;

CREATE FUNCTION budograph_private.portal_exchange(p_event UUID,p_code_hash TEXT,p_session UUID,p_session_hash TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.portal_access;r public.portal_registration;stamp TIMESTAMPTZ:=clock_timestamp();rid UUID;expiry TIMESTAMPTZ;
BEGIN
 PERFORM budograph_private.portal_event_lock(p_event);
 PERFORM 1 FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 SELECT request_id INTO rid FROM public.portal_access WHERE event_id=p_event AND kind='CODE' AND token_hash=p_code_hash;
 IF rid IS NULL THEN PERFORM budograph_private.portal_fail('ACCESS_UNAVAILABLE',401); END IF;
 SELECT * INTO r FROM public.portal_registration WHERE event_id=p_event AND id=rid FOR UPDATE;
 SELECT * INTO c FROM public.portal_access WHERE event_id=p_event AND kind='CODE' AND token_hash=p_code_hash FOR UPDATE;
 IF c.id IS NULL OR c.revoked_at IS NOT NULL OR c.created_at>stamp OR c.expires_at<=stamp OR r.privacy_expires_at IS NULL
  OR r.privacy_expires_at<=stamp OR budograph_private.portal_event_deadline(p_event)<=stamp THEN PERFORM budograph_private.portal_fail('ACCESS_UNAVAILABLE',401); END IF;
 IF p_session IS NULL OR p_session_hash IS NULL OR p_session_hash !~ '^[a-f0-9]{64}$' OR p_session_hash=p_code_hash THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 IF (SELECT count(*) FROM public.portal_access s WHERE s.event_id=p_event AND s.parent_code_id=c.id AND s.kind='SESSION' AND s.revoked_at IS NULL
   AND s.expires_at>stamp AND s.absolute_expires_at>stamp AND s.last_refreshed_at+interval '30 minutes'>stamp)>=5 THEN
  PERFORM budograph_private.portal_fail('SESSION_LIMIT_REACHED',409);
 END IF;
 expiry:=least(stamp+interval '8 hours',c.expires_at,r.privacy_expires_at,budograph_private.portal_event_deadline(p_event));
 INSERT INTO public.portal_access(id,event_id,request_id,kind,token_hash,created_at,expires_at,version,parent_code_id,parent_kind,last_refreshed_at,absolute_expires_at)
  VALUES(p_session,p_event,rid,'SESSION',p_session_hash,stamp,expiry,1,c.id,'CODE',stamp,stamp+interval '8 hours');
 RETURN budograph_private.portal_access_state(p_event,p_session_hash,FALSE);
END $$;

CREATE FUNCTION budograph_private.portal_refresh(p_event UUID,p_hash TEXT,p_expected INTEGER,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a JSONB;replay JSONB;stamp TIMESTAMPTZ:=clock_timestamp();sid UUID;
BEGIN
 a:=budograph_private.portal_access_state(p_event,p_hash,TRUE);sid:=(a->>'sessionId')::uuid;
 replay:=budograph_private.portal_control_replay(p_event,NULL,sid,'REFRESH',p_key,p_fingerprint);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 IF (a->>'sessionVersion')::integer IS DISTINCT FROM p_expected THEN PERFORM budograph_private.portal_fail('STALE_SESSION',409); END IF;
 IF p_expected>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;
 UPDATE public.portal_access SET version=version+1,last_refreshed_at=stamp WHERE event_id=p_event AND id=sid;
 a:=budograph_private.portal_access_state(p_event,p_hash,FALSE);
 RETURN budograph_private.portal_control_save(p_event,NULL,sid,'REFRESH',p_key,p_fingerprint,
  jsonb_build_object('sessionVersion',(a->>'sessionVersion')::integer,'expiresAt',a->'expiresAt','absoluteExpiresAt',a->'absoluteExpiresAt'));
END $$;

CREATE FUNCTION budograph_private.portal_logout(p_event UUID,p_hash TEXT,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a JSONB;sid UUID;
BEGIN
 a:=budograph_private.portal_access_state(p_event,p_hash,TRUE);sid:=(a->>'sessionId')::uuid;
 PERFORM budograph_private.portal_control_replay(p_event,NULL,sid,'LOGOUT',p_key,p_fingerprint);
 IF (a->>'sessionVersion')::integer>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;
 UPDATE public.portal_access SET revoked_at=clock_timestamp(),version=version+1 WHERE event_id=p_event AND id=sid;
 RETURN budograph_private.portal_control_save(p_event,NULL,sid,'LOGOUT',p_key,p_fingerprint,jsonb_build_object('loggedOut',true));
END $$;

CREATE FUNCTION budograph_private.portal_submit_initial(p_event UUID,p_hash TEXT,p_expected_root INTEGER,p_expected_config INTEGER,p_declaration JSONB,p_saved BOOLEAN,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a JSONB;rid UUID;cfg public.portal_event_state;r public.portal_registration;receipt public.portal_command;stamp TIMESTAMPTZ:=clock_timestamp();doc JSONB;club TEXT;preferred TEXT;rev INTEGER;k TEXT;effect JSONB;
BEGIN
 a:=budograph_private.portal_access_state(p_event,p_hash,TRUE);rid:=(a->>'requestId')::uuid;
 IF p_key IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 SELECT * INTO receipt FROM public.portal_command c WHERE c.event_id=p_event AND c.actor_request_id=rid AND c.operation_kind='INITIAL' AND c.operation_key=p_key;
 IF FOUND THEN
  IF receipt.fingerprint<>p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409); END IF;
  RETURN jsonb_build_object('requestId',rid,'revision',receipt.effect_revision,'replayed',true,'workflow',a->'workflow','requestVersion',a->'requestVersion');
 END IF;
 cfg:=budograph_private.portal_require_open(p_event,p_expected_config);
 SELECT * INTO r FROM public.portal_registration WHERE event_id=p_event AND id=rid;
 IF r.version IS DISTINCT FROM p_expected_root THEN PERFORM budograph_private.portal_fail('STALE_REQUEST',409); END IF;
 IF r.workflow<>'DRAFT' THEN PERFORM budograph_private.portal_fail('CHANGE_PENDING',409); END IF;
 IF r.version>=2147483646 OR cfg.request_epoch>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;
 IF p_saved IS DISTINCT FROM TRUE OR p_declaration IS NULL OR NOT public.portal_initial_declaration_valid(p_declaration)
  OR p_declaration->>'blockId' IS DISTINCT FROM cfg.block_id::text OR p_declaration->'noticeVersion' IS DISTINCT FROM to_jsonb(cfg.config_version)
  OR octet_length(p_declaration::text)>8192 THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 FOREACH k IN ARRAY ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment'] LOOP
  IF cfg.field_policy->k='false'::jsonb AND p_declaration?k AND p_declaration->k<>'null'::jsonb
   AND NOT(k='personalEquipment' AND p_declaration->k='[]'::jsonb) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 END LOOP;
 SELECT document INTO doc FROM public.seminar_program WHERE event_id=p_event;
 club:=p_declaration->>'clubId';preferred:=p_declaration->>'preferredGroupId';
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(doc->'groups') g JOIN jsonb_array_elements(doc->'clubs') c ON c.value->>'id'=g.value->>'clubId'
   WHERE (g.value->>'id')::uuid=ANY(cfg.allowed_group_ids) AND g.value->>'clubId'=club AND c.value->>'confirmation'='confirmed'
    AND g.value->'compositionConfirmed'='true'::jsonb AND (preferred IS NULL OR preferred=g.value->>'id')) THEN
  PERFORM budograph_private.portal_fail('INCOMPATIBLE_GROUP',400);
 END IF;
 rev:=1;
 INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,base_participation_version,created_at,config_version_seen,notice_version)
  VALUES(p_event,rid,rev,'INITIAL',p_declaration,NULL,stamp,cfg.config_version,cfg.config_version);
 UPDATE public.portal_registration SET version=version+1,workflow='PENDING',latest_revision=rev,pending_revision=rev,
  privacy_expires_at=least(stamp+interval '720 hours',budograph_private.portal_event_deadline(p_event)) WHERE event_id=p_event AND id=rid;
 UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=p_event;
 INSERT INTO public.portal_command(event_id,id,actor_kind,actor_request_id,actor_member_id,operation_kind,operation_key,fingerprint,effect_request_id,effect_revision,created_at)
  VALUES(p_event,gen_random_uuid(),'REQUEST',rid,NULL,'INITIAL',p_key,p_fingerprint,rid,rev,stamp);
 effect:=jsonb_build_object('requestId',rid,'revision',rev,'requestVersion',r.version+1,'workflow','PENDING','replayed',false);
 RETURN effect;
END $$;

CREATE FUNCTION budograph_private.portal_revoke_request_access(p_event UUID,p_user TEXT,p_request UUID,p_expected INTEGER,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID;c public.portal_access;replay JSONB;
BEGIN
 PERFORM budograph_private.portal_event_lock(p_event);mid:=budograph_private.portal_member_lock(p_event,p_user);
 PERFORM 1 FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 replay:=budograph_private.portal_control_replay(p_event,mid,NULL,'REVOKE_ACCESS',p_key,p_fingerprint);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 PERFORM 1 FROM public.portal_registration WHERE event_id=p_event AND id=p_request FOR UPDATE;
 IF NOT FOUND THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
 SELECT * INTO c FROM public.portal_access WHERE event_id=p_event AND request_id=p_request AND kind='CODE' ORDER BY id LIMIT 1 FOR UPDATE;
 IF c.id IS NULL THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
 IF c.version IS DISTINCT FROM p_expected THEN PERFORM budograph_private.portal_fail('STALE_ACCESS',409); END IF;
 IF EXISTS(SELECT 1 FROM public.portal_access WHERE event_id=p_event AND request_id=p_request AND revoked_at IS NULL AND version>=2147483646) THEN
  PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);
 END IF;
 PERFORM 1 FROM public.portal_access WHERE event_id=p_event AND request_id=p_request AND kind='SESSION' ORDER BY id FOR UPDATE;
 UPDATE public.portal_access SET revoked_at=clock_timestamp(),version=version+1 WHERE event_id=p_event AND request_id=p_request AND revoked_at IS NULL;
 RETURN budograph_private.portal_control_save(p_event,mid,NULL,'REVOKE_ACCESS',p_key,p_fingerprint,jsonb_build_object('requestId',p_request,'revoked',true));
END $$;

CREATE FUNCTION budograph_private.portal_self(p_event UUID,p_hash TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 RETURN budograph_private.portal_access_state(p_event,p_hash,FALSE);
END $$;

CREATE FUNCTION budograph_private.portal_operation(p_event UUID,p_user TEXT,p_hash TEXT,p_kind TEXT,p_key UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a JSONB;mid UUID;effect JSONB;
BEGIN
 IF p_key IS NULL OR p_kind IS NULL OR p_kind NOT IN ('INITIAL','CONFIGURE','AVAILABILITY','REFRESH','LOGOUT','REVOKE_ACCESS')
  OR (p_user IS NULL)=(p_hash IS NULL) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 IF p_user IS NOT NULL THEN
  PERFORM 1 FROM public.event WHERE id=p_event AND archived_at IS NULL;
  IF NOT FOUND THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
  mid:=budograph_private.portal_member_lock(p_event,p_user);
  IF p_kind NOT IN ('CONFIGURE','AVAILABILITY','REVOKE_ACCESS') THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
  SELECT c.effect INTO effect FROM public.portal_control_command c WHERE c.event_id=p_event AND c.actor_member_id=mid AND c.operation_kind=p_kind AND c.operation_key=p_key;
 ELSE
  a:=budograph_private.portal_access_state(p_event,p_hash,FALSE);
  IF p_kind='INITIAL' THEN
   SELECT jsonb_build_object('requestId',c.effect_request_id,'revision',c.effect_revision,'requestVersion',a->'requestVersion','workflow',a->'workflow') INTO effect
    FROM public.portal_command c WHERE c.event_id=p_event AND c.actor_request_id=(a->>'requestId')::uuid AND c.operation_kind='INITIAL' AND c.operation_key=p_key;
  ELSIF p_kind IN ('REFRESH','LOGOUT') THEN
   SELECT c.effect INTO effect FROM public.portal_control_command c WHERE c.event_id=p_event AND c.actor_session_id=(a->>'sessionId')::uuid AND c.operation_kind=p_kind AND c.operation_key=p_key;
  ELSE PERFORM budograph_private.portal_fail('NOT_FOUND',404);END IF;
 END IF;
 IF effect IS NULL THEN RETURN jsonb_build_object('outcome','UNKNOWN'); END IF;
 RETURN jsonb_build_object('outcome','COMMITTED','effect',effect);
END $$;

CREATE FUNCTION budograph_private.consume_portal_limits(p_rules JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item JSONB;k TEXT;sc TEXT;lim INTEGER;span INTERVAL;stamp TIMESTAMPTZ;old budograph_private.portal_rate_window;v TIMESTAMPTZ[];retry INTEGER:=0;missing INTEGER;
BEGIN
 IF jsonb_typeof(p_rules) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rules) NOT BETWEEN 1 AND 2 THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
 IF (SELECT count(DISTINCT value->>'key') FROM jsonb_array_elements(p_rules))<>jsonb_array_length(p_rules) THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
 PERFORM pg_advisory_xact_lock(43160,21);stamp:=clock_timestamp();
 FOR item IN SELECT value FROM jsonb_array_elements(p_rules) ORDER BY value->>'key' LOOP
  k:=item->>'key';sc:=item->>'scope';
  IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT(item ?& ARRAY['key','scope']) OR item-ARRAY['key','scope']<>'{}'::jsonb
   OR k IS NULL OR k !~ '^[a-f0-9]{64}$' OR sc IS NULL OR sc NOT IN ('START15','START24','MUTATION','READ_SESSION','READ_EVENT') THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
  lim:=CASE sc WHEN 'START15' THEN 5 WHEN 'START24' THEN 20 WHEN 'MUTATION' THEN 10 WHEN 'READ_SESSION' THEN 60 ELSE 3000 END;
  span:=CASE sc WHEN 'START15' THEN interval '15 minutes' WHEN 'START24' THEN interval '24 hours' WHEN 'MUTATION' THEN interval '15 minutes' ELSE interval '60 seconds' END;
  SELECT * INTO old FROM budograph_private.portal_rate_window WHERE key_hash=k;
  IF FOUND AND (old.scope<>sc OR EXISTS(SELECT 1 FROM unnest(old.samples) t WHERE NOT isfinite(t) OR t>stamp)) THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
  SELECT array_agg(t ORDER BY t) INTO v FROM unnest(old.samples) t WHERE t>stamp-span;
  IF coalesce(cardinality(v),0)>=lim THEN retry:=greatest(retry,ceil(extract(epoch FROM v[1]+span-stamp))::integer,1);END IF;
 END LOOP;
 IF retry>0 THEN RETURN jsonb_build_object('allowed',false,'retryAfter',retry); END IF;
 SELECT count(*) INTO missing FROM jsonb_array_elements(p_rules) q WHERE NOT EXISTS(SELECT 1 FROM budograph_private.portal_rate_window w WHERE w.key_hash=q.value->>'key');
 IF (SELECT count(*) FROM budograph_private.portal_rate_window)+missing>10000 THEN
  DELETE FROM budograph_private.portal_rate_window WHERE key_hash IN(SELECT key_hash FROM budograph_private.portal_rate_window WHERE expires_at<=stamp ORDER BY expires_at,key_hash LIMIT 32);
  SELECT count(*) INTO missing FROM jsonb_array_elements(p_rules) q WHERE NOT EXISTS(SELECT 1 FROM budograph_private.portal_rate_window w WHERE w.key_hash=q.value->>'key');
  IF (SELECT count(*) FROM budograph_private.portal_rate_window)+missing>10000 THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
 END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_rules) ORDER BY value->>'key' LOOP
  k:=item->>'key';sc:=item->>'scope';
  span:=CASE sc WHEN 'START15' THEN interval '15 minutes' WHEN 'START24' THEN interval '24 hours' WHEN 'MUTATION' THEN interval '15 minutes' ELSE interval '60 seconds' END;
  SELECT array_agg(t ORDER BY t) INTO v FROM budograph_private.portal_rate_window w,LATERAL unnest(w.samples) t WHERE w.key_hash=k AND t>stamp-span;
  INSERT INTO budograph_private.portal_rate_window(key_hash,scope,samples,expires_at) VALUES(k,sc,array_append(coalesce(v,ARRAY[]::TIMESTAMPTZ[]),stamp),stamp+span)
   ON CONFLICT(key_hash) DO UPDATE SET samples=EXCLUDED.samples,expires_at=EXCLUDED.expires_at;
 END LOOP;
 RETURN jsonb_build_object('allowed',true,'retryAfter',0);
END $$;

CREATE FUNCTION budograph_private.portal_tighten_event_expiry() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ceiling TIMESTAMPTZ;previous TIMESTAMPTZ;r RECORD;
BEGIN
 ceiling:=((NEW.end_date+1)::timestamp AT TIME ZONE NEW.timezone)+interval '168 hours';
 previous:=((OLD.end_date+1)::timestamp AT TIME ZONE OLD.timezone)+interval '168 hours';
 IF ceiling>=previous THEN RETURN NEW; END IF;
 -- The Event UPDATE already owns the Event lock. Retain the shared lock order.
 PERFORM 1 FROM public.portal_event_state WHERE event_id=NEW.id FOR UPDATE;
 FOR r IN SELECT id FROM public.portal_registration WHERE event_id=NEW.id ORDER BY id FOR UPDATE LOOP
  UPDATE public.portal_registration SET privacy_expires_at=least(privacy_expires_at,ceiling)
   WHERE event_id=NEW.id AND id=r.id AND workflow IN ('DRAFT','PENDING') AND privacy_expires_at>ceiling;
  PERFORM 1 FROM public.portal_access WHERE event_id=NEW.id AND request_id=r.id AND kind='CODE' ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.portal_access WHERE event_id=NEW.id AND request_id=r.id AND kind='SESSION' ORDER BY id FOR UPDATE;
  UPDATE public.portal_access SET expires_at=least(expires_at,ceiling) WHERE event_id=NEW.id AND request_id=r.id AND expires_at>ceiling;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER portal_event_expiry_ceiling AFTER UPDATE OF end_date,timezone ON public.event
 FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_tighten_event_expiry();

DO $$ DECLARE f RECORD; BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='budograph_private' AND (p.proname LIKE 'portal_%' OR p.proname='consume_portal_limits') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,budograph_runtime,anon,authenticated,service_role',f.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION
 budograph_private.portal_configure(UUID,TEXT,INTEGER,INTEGER,INTEGER,JSONB,JSONB,JSONB,UUID,TEXT),
 budograph_private.portal_set_availability(UUID,TEXT,INTEGER,TEXT,UUID,TEXT),
 budograph_private.portal_start(UUID,INTEGER,UUID,UUID,TEXT,UUID,TEXT),
 budograph_private.portal_exchange(UUID,TEXT,UUID,TEXT),
 budograph_private.portal_refresh(UUID,TEXT,INTEGER,UUID,TEXT),
 budograph_private.portal_logout(UUID,TEXT,UUID,TEXT),
 budograph_private.portal_submit_initial(UUID,TEXT,INTEGER,INTEGER,JSONB,BOOLEAN,UUID,TEXT),
 budograph_private.portal_revoke_request_access(UUID,TEXT,UUID,INTEGER,UUID,TEXT),
 budograph_private.portal_self(UUID,TEXT),
 budograph_private.portal_operation(UUID,TEXT,TEXT,TEXT,UUID),
 budograph_private.consume_portal_limits(JSONB) TO budograph_runtime;
-- No purge capability, new identity/publication or existing table-wide DML.
