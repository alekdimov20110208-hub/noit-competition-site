-- SPDX-License-Identifier: GPL-3.0-only
-- NOIT-03B2B: intake storage foundation only. Runtime has SELECT only.
-- No accepted participation, credentials, publication, backfill or count effect.
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$ BEGIN
 IF current_user<>'budograph_migrator' OR session_user<>'postgres'
 OR current_database()<>'postgres' THEN
  RAISE EXCEPTION 'Verified isolated migrator identity required.';
 END IF;
END $$;

CREATE FUNCTION public.portal_initial_declaration_valid(d JSONB) RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE v TEXT; k TEXT; item JSONB;
BEGIN
 IF jsonb_typeof(d)<>'object'
 OR NOT (d ?& ARRAY['displayName','clubId','blockId','adultAttestation','noticeVersion'])
 OR d-ARRAY['displayName','clubId','blockId','adultAttestation','noticeVersion','preferredGroupId','contactEmail','experienceText','personalEquipment']<>'{}'::jsonb
 OR d->'adultAttestation'<>'true'::jsonb THEN RETURN FALSE; END IF;
 IF jsonb_typeof(d->'displayName') IS DISTINCT FROM 'string' THEN RETURN FALSE; END IF;
 v:=d->>'displayName';
 IF length(v) NOT BETWEEN 1 AND 120 OR octet_length(v)>480 OR btrim(v)<>v
 OR normalize(v,NFC)<>v OR v ~ '[[:cntrl:]]' OR v ~ U&'[\007F-\009F]' THEN RETURN FALSE; END IF;
 FOREACH k IN ARRAY ARRAY['clubId','blockId','preferredGroupId'] LOOP
  IF k='preferredGroupId' AND (NOT d?k OR d->k='null'::jsonb) THEN CONTINUE; END IF;
  IF jsonb_typeof(d->k) IS DISTINCT FROM 'string' OR (d->>k) !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RETURN FALSE; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['contactEmail','experienceText'] LOOP
  IF NOT d?k OR d->k='null'::jsonb THEN CONTINUE; END IF;
  IF jsonb_typeof(d->k) IS DISTINCT FROM 'string' THEN RETURN FALSE; END IF;
  v:=d->>k;
  IF length(v)<1 OR btrim(v)<>v OR normalize(v,NFC)<>v
   OR v ~ '[[:cntrl:]]' OR v ~ U&'[\007F-\009F]' THEN RETURN FALSE; END IF;
  IF k='experienceText' AND length(v)>64 THEN RETURN FALSE; END IF;
  IF k='contactEmail' AND (length(v)>254 OR v<>lower(v)
   OR v !~ '^[a-z0-9_+''.-]+@[a-z0-9.-]+\.[a-z]{2,}$') THEN RETURN FALSE; END IF;
 END LOOP;
 IF d?'personalEquipment' THEN
  IF jsonb_typeof(d->'personalEquipment') IS DISTINCT FROM 'array' THEN RETURN FALSE; END IF;
  IF jsonb_array_length(d->'personalEquipment')>8 THEN RETURN FALSE; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(d->'personalEquipment') LOOP
   IF jsonb_typeof(item)<>'object' OR NOT(item ?& ARRAY['kind','quantity'])
   OR item-ARRAY['kind','quantity','otherLabel']<>'{}'::jsonb
   OR jsonb_typeof(item->'kind') IS DISTINCT FROM 'string'
   OR (item->>'kind') NOT IN ('jo','bokken','other')
   OR jsonb_typeof(item->'quantity') IS DISTINCT FROM 'number'
   OR (item->>'quantity') !~ '^(0|[1-9][0-9]?)$' THEN RETURN FALSE; END IF;
   IF item?'otherLabel' AND item->'otherLabel'<>'null'::jsonb THEN
    IF jsonb_typeof(item->'otherLabel') IS DISTINCT FROM 'string' THEN RETURN FALSE; END IF;
    v:=item->>'otherLabel';
    IF length(v) NOT BETWEEN 1 AND 32 OR btrim(v)<>v OR normalize(v,NFC)<>v
    OR v ~ '[[:cntrl:]]' OR v ~ U&'[\007F-\009F]' THEN RETURN FALSE; END IF;
   END IF;
  END LOOP;
 END IF;
 RETURN TRUE;
END $$;

CREATE TABLE public.portal_event_state (
 event_id UUID PRIMARY KEY REFERENCES public.seminar_program(event_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 config_version INTEGER NOT NULL CHECK(config_version BETWEEN 1 AND 2147483646),
 availability TEXT NOT NULL CHECK(availability IN ('CLOSED','OPEN','PAUSED')),
 attendance_mode TEXT NOT NULL CHECK(attendance_mode='MANUAL'),
 block_id UUID NOT NULL,
 block_start_at TIMESTAMPTZ NOT NULL CHECK(isfinite(block_start_at)),
 block_end_at TIMESTAMPTZ NOT NULL CHECK(isfinite(block_end_at) AND block_end_at>block_start_at),
 block_label TEXT NOT NULL CHECK(length(block_label) BETWEEN 1 AND 120 AND octet_length(block_label)<=480 AND btrim(block_label)=block_label),
 allowed_group_ids UUID[] NOT NULL CHECK(array_ndims(allowed_group_ids)=1 AND array_lower(allowed_group_ids,1)=1
  AND cardinality(allowed_group_ids) BETWEEN 1 AND 2 AND array_position(allowed_group_ids,NULL) IS NULL
  AND (cardinality(allowed_group_ids)=1 OR allowed_group_ids[1]<>allowed_group_ids[2])),
 field_policy JSONB NOT NULL CHECK(jsonb_typeof(field_policy)='object'
  AND field_policy ?& ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment']
  AND field_policy-ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment']='{}'::jsonb
  AND jsonb_typeof(field_policy->'contactEmail')='boolean' AND jsonb_typeof(field_policy->'experienceText')='boolean'
  AND jsonb_typeof(field_policy->'preferredGroupId')='boolean' AND jsonb_typeof(field_policy->'personalEquipment')='boolean'),
 discipline_key TEXT CHECK(length(discipline_key)<=64 AND discipline_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
 request_epoch INTEGER NOT NULL CHECK(request_epoch BETWEEN 1 AND 2147483646),
 attendance_epoch INTEGER NOT NULL CHECK(attendance_epoch BETWEEN 1 AND 2147483646)
);
CREATE TABLE public.portal_registration (
 id UUID PRIMARY KEY,
 event_id UUID NOT NULL REFERENCES public.portal_event_state(event_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483646),
 workflow TEXT NOT NULL CHECK(workflow IN ('DRAFT','PENDING','CLOSED')),
 latest_revision INTEGER CHECK(latest_revision BETWEEN 1 AND 32),
 pending_revision INTEGER CHECK(pending_revision BETWEEN 1 AND 32),
 last_decision TEXT NOT NULL CHECK(last_decision IN ('NONE','REJECTED')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 UNIQUE(event_id,id),
 CHECK((workflow='DRAFT' AND latest_revision IS NULL AND pending_revision IS NULL AND last_decision='NONE')
 OR (workflow='PENDING' AND latest_revision IS NOT NULL AND pending_revision IS NOT NULL AND pending_revision=latest_revision)
 OR (workflow='CLOSED' AND latest_revision IS NOT NULL AND pending_revision IS NULL AND last_decision='REJECTED'))
);
CREATE INDEX portal_registration_queue ON public.portal_registration(event_id,workflow,id);
CREATE TABLE public.portal_registration_revision (
 event_id UUID NOT NULL,
 request_id UUID NOT NULL,
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 32),
 kind TEXT NOT NULL CHECK(kind='INITIAL'),
 declaration JSONB NOT NULL CHECK(octet_length(declaration::text)<=8192 AND public.portal_initial_declaration_valid(declaration)),
 base_participation_version INTEGER CHECK(base_participation_version IS NULL),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 config_version_seen INTEGER NOT NULL CHECK(config_version_seen BETWEEN 1 AND 2147483646),
 notice_version INTEGER NOT NULL CHECK(notice_version BETWEEN 1 AND 2147483646),
 PRIMARY KEY(event_id,request_id,revision),
 FOREIGN KEY(event_id,request_id) REFERENCES public.portal_registration(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK(notice_version=config_version_seen AND declaration->'noticeVersion'=to_jsonb(notice_version))
);
ALTER TABLE public.portal_registration ADD CONSTRAINT portal_registration_latest_fk
 FOREIGN KEY(event_id,id,latest_revision) REFERENCES public.portal_registration_revision(event_id,request_id,revision)
 ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.portal_registration ADD CONSTRAINT portal_registration_pending_fk
 FOREIGN KEY(event_id,id,pending_revision) REFERENCES public.portal_registration_revision(event_id,request_id,revision)
 ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE public.portal_command (
 event_id UUID NOT NULL REFERENCES public.portal_event_state(event_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 id UUID NOT NULL,
 actor_kind TEXT NOT NULL CHECK(actor_kind IN ('REQUEST','ORGANIZER')),
 actor_request_id UUID,
 actor_member_id UUID,
 operation_kind TEXT NOT NULL CHECK(operation_kind IN ('INITIAL','REJECT')),
 operation_key UUID NOT NULL,
 fingerprint TEXT NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
 effect_request_id UUID NOT NULL,
 effect_revision INTEGER NOT NULL CHECK(effect_revision BETWEEN 1 AND 32),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 PRIMARY KEY(event_id,id),
 FOREIGN KEY(event_id,actor_request_id) REFERENCES public.portal_registration(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(event_id,actor_member_id) REFERENCES public.event_member(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(event_id,effect_request_id,effect_revision) REFERENCES public.portal_registration_revision(event_id,request_id,revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK((actor_kind='REQUEST' AND actor_request_id IS NOT NULL AND actor_member_id IS NULL
   AND operation_kind='INITIAL' AND actor_request_id=effect_request_id)
 OR (actor_kind='ORGANIZER' AND actor_request_id IS NULL AND actor_member_id IS NOT NULL AND operation_kind='REJECT'))
);
CREATE UNIQUE INDEX portal_command_request_key ON public.portal_command(event_id,actor_request_id,operation_kind,operation_key) WHERE actor_request_id IS NOT NULL;
CREATE UNIQUE INDEX portal_command_member_key ON public.portal_command(event_id,actor_member_id,operation_kind,operation_key) WHERE actor_member_id IS NOT NULL;
CREATE INDEX portal_command_effect ON public.portal_command(event_id,effect_request_id,effect_revision);

CREATE FUNCTION public.portal_intake_lock_event() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ev UUID; e RECORD;
BEGIN
 IF TG_OP='DELETE' THEN ev:=OLD.event_id; ELSE ev:=NEW.event_id; END IF;
 IF TG_OP='UPDATE' AND NEW.event_id IS DISTINCT FROM OLD.event_id THEN
  RAISE EXCEPTION 'Portal Event identity is immutable.' USING ERRCODE='23514';
 END IF;
 SELECT start_date,end_date,timezone INTO e FROM public.event WHERE id=ev FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing portal Event.' USING ERRCODE='23503'; END IF;
 IF TG_TABLE_NAME='portal_registration' AND TG_OP='INSERT'
 AND (SELECT count(*) FROM public.portal_registration WHERE event_id=ev)>=200 THEN
  RAISE EXCEPTION 'Retained request root limit.' USING ERRCODE='23514';
 END IF;
 IF TG_TABLE_NAME='portal_registration' AND TG_OP='UPDATE' THEN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
   RAISE EXCEPTION 'Portal request identity is immutable.' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='portal_event_state' AND TG_OP<>'DELETE' THEN
  IF NOT isfinite(NEW.block_start_at) OR NOT isfinite(NEW.block_end_at)
  OR (NEW.block_start_at AT TIME ZONE e.timezone)::date<e.start_date
  OR ((NEW.block_end_at-interval '1 microsecond') AT TIME ZONE e.timezone)::date>e.end_date THEN
   RAISE EXCEPTION 'Block outside Event.' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION public.portal_intake_check_roots() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ev UUID; rid UUID; r RECORD; n BIGINT; lo INTEGER; hi INTEGER; cfg INTEGER;
BEGIN
 IF TG_OP='DELETE' THEN ev:=OLD.event_id; ELSE ev:=NEW.event_id; END IF;
 IF TG_TABLE_NAME='portal_registration' THEN
  IF TG_OP='DELETE' THEN rid:=OLD.id; ELSE rid:=NEW.id; END IF;
 ELSIF TG_TABLE_NAME='portal_registration_revision' THEN
  IF TG_OP='DELETE' THEN rid:=OLD.request_id; ELSE rid:=NEW.request_id; END IF;
 END IF;
 SELECT config_version INTO cfg FROM public.portal_event_state WHERE event_id=ev;
 FOR r IN SELECT * FROM public.portal_registration WHERE event_id=ev AND (rid IS NULL OR id=rid) LOOP
  SELECT count(*),min(revision),max(revision) INTO n,lo,hi
   FROM public.portal_registration_revision WHERE event_id=ev AND request_id=r.id;
  IF n>32 OR (n>0 AND (lo<>1 OR hi<>n)) OR r.latest_revision IS DISTINCT FROM hi
  OR EXISTS(SELECT 1 FROM public.portal_registration_revision WHERE event_id=ev AND request_id=r.id AND config_version_seen>cfg)
  OR EXISTS(SELECT 1 FROM (SELECT created_at,lag(created_at) OVER(ORDER BY revision) previous
    FROM public.portal_registration_revision WHERE event_id=ev AND request_id=r.id) times WHERE created_at<previous) THEN
   RAISE EXCEPTION 'Invalid contiguous portal revision state.' USING ERRCODE='23514';
  END IF;
 END LOOP;
 RETURN NULL;
END $$;
DO $$ DECLARE tab TEXT; role_name TEXT; BEGIN
 FOREACH tab IN ARRAY ARRAY['portal_event_state','portal_registration','portal_registration_revision','portal_command'] LOOP
  EXECUTE format('CREATE TRIGGER portal_event_lock BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.portal_intake_lock_event()',tab);
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC,budograph_runtime,anon,authenticated,service_role',tab);
  EXECUTE format('GRANT SELECT ON TABLE public.%I TO budograph_runtime',tab);
  EXECUTE format('CREATE POLICY runtime_select ON public.%I FOR SELECT TO budograph_runtime USING(true)',tab);
 END LOOP;
 FOREACH tab IN ARRAY ARRAY['portal_event_state','portal_registration','portal_registration_revision'] LOOP
  EXECUTE format('CREATE CONSTRAINT TRIGGER portal_consistent_revisions AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.portal_intake_check_roots()',tab);
 END LOOP;
 FOREACH tab IN ARRAY ARRAY['portal_registration_revision','portal_command'] LOOP
  EXECUTE format('CREATE TRIGGER portal_history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation()',tab);
 END LOOP;
 FOREACH role_name IN ARRAY ARRAY['PUBLIC','budograph_runtime','anon','authenticated','service_role'] LOOP
  IF role_name='PUBLIC' THEN
   REVOKE ALL ON FUNCTION public.portal_initial_declaration_valid(JSONB),public.portal_intake_lock_event(),public.portal_intake_check_roots() FROM PUBLIC;
  ELSE
   EXECUTE format('REVOKE ALL ON FUNCTION public.portal_initial_declaration_valid(JSONB),public.portal_intake_lock_event(),public.portal_intake_check_roots() FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
-- Existing creator default privileges are retained unchanged from0014.
-- No runtime write policy/grant, identity seed, Event backfill or Program edit.

