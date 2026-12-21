-- SPDX-License-Identifier: GPL-3.0-only
-- NOIT-04B. Approval is separate from native validity. No feature activation.
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$ BEGIN
 IF current_user<>'budograph_migrator' OR session_user<>'postgres' OR current_database()<>'postgres' THEN
  RAISE EXCEPTION 'Verified isolated migrator identity required.';
 END IF;
END $$;

-- Both actions occupy one existing (event,member,kind,key) namespace.
ALTER TABLE public.portal_control_command DROP CONSTRAINT portal_control_kind_v7,DROP CONSTRAINT portal_control_actor_v7;
ALTER TABLE public.portal_control_command
 ADD CONSTRAINT portal_control_kind_v8 CHECK(operation_kind IN ('CONFIGURE','AVAILABILITY','REFRESH','LOGOUT','REVOKE_ACCESS','REVIEW_BATCH','CUTOVER','LIFECYCLE','PUBLICATION')),
 ADD CONSTRAINT portal_control_actor_v8 CHECK(
 (actor_kind='ORGANIZER' AND actor_member_id IS NOT NULL AND actor_session_id IS NULL AND actor_session_kind IS NULL
  AND operation_kind IN ('CONFIGURE','AVAILABILITY','REVOKE_ACCESS','REVIEW_BATCH','CUTOVER','LIFECYCLE','PUBLICATION'))
 OR (actor_kind='SESSION' AND actor_member_id IS NULL AND actor_session_id IS NOT NULL AND actor_session_kind IS NOT DISTINCT FROM 'SESSION' AND operation_kind IN ('REFRESH','LOGOUT'))),
 ADD CONSTRAINT portal_publication_effect_v8 CHECK(operation_kind<>'PUBLICATION' OR
  (effect ?& ARRAY['action','revision','versionId','epoch','state'] AND
   ((effect->>'action'='PUBLISH' AND effect->>'state'='ACTIVE') OR
    (effect->>'action'='SUSPEND' AND effect->>'state'='SUSPENDED'))) IS TRUE);

CREATE TABLE public.portal_publication (
 event_id UUID NOT NULL REFERENCES public.portal_event_state(event_id) ON DELETE RESTRICT,
 id UUID NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483646),
 previous_id UUID, format_version INTEGER NOT NULL DEFAULT 1 CHECK(format_version=1),
 program_revision INTEGER NOT NULL CHECK(program_revision>0), attendance_epoch INTEGER NOT NULL CHECK(attendance_epoch>=0),
 approver UUID NOT NULL, approved_at TIMESTAMPTZ NOT NULL CHECK(isfinite(approved_at)),
 retain_until TIMESTAMPTZ NOT NULL CHECK(isfinite(retain_until) AND retain_until>approved_at),
 approval JSONB NOT NULL, approval_digest TEXT NOT NULL CHECK(approval_digest ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(event_id,id), UNIQUE(event_id,revision), UNIQUE(event_id,id,revision),
 FOREIGN KEY(event_id,previous_id) REFERENCES public.portal_publication(event_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(event_id,approver) REFERENCES public.event_member(event_id,id) ON DELETE RESTRICT,
 CHECK((revision=1)=(previous_id IS NULL) AND previous_id IS DISTINCT FROM id),
 CHECK((approval->>'kind'='APPROVED' AND approval->>'nativeValidation'='VALID' AND approval->>'versionId'=id::text
  AND (approval->>'revision')::integer=revision AND approval->>'approvedByMemberId'=approver::text
  AND approval#>>'{content,eventId}'=event_id::text AND (approval#>>'{readSet,stamp,programRevision}')::integer=program_revision
  AND (approval#>>'{readSet,stamp,attendanceEpoch}')::integer=attendance_epoch
  AND jsonb_array_length(approval#>'{content,assignments}') BETWEEN 1 AND 60
  AND jsonb_array_length(approval#>'{content,sessions}') BETWEEN 1 AND 6) IS TRUE)
);
CREATE TRIGGER portal_publication_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.portal_publication
 FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation();

CREATE TABLE public.portal_publication_head (
 event_id UUID PRIMARY KEY, version_id UUID NOT NULL, revision INTEGER NOT NULL,
 epoch INTEGER NOT NULL CHECK(epoch BETWEEN revision AND 2147483646),
 state TEXT NOT NULL CHECK(state IN ('ACTIVE','SUSPENDED')),
 last_suspended_revision INTEGER NOT NULL CHECK(last_suspended_revision BETWEEN 0 AND revision),
 changed_at TIMESTAMPTZ NOT NULL CHECK(isfinite(changed_at)), actor UUID NOT NULL, reason TEXT,
 FOREIGN KEY(event_id,actor) REFERENCES public.event_member(event_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(event_id,version_id,revision) REFERENCES public.portal_publication(event_id,id,revision) ON DELETE RESTRICT,
 CHECK((state='ACTIVE' AND reason IS NULL AND last_suspended_revision<revision) OR
       (state='SUSPENDED' AND reason IS NOT NULL AND reason IN ('SAFETY','SCHEDULE_ERROR','EMERGENCY') AND last_suspended_revision=revision))
);
ALTER TABLE public.portal_publication ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_publication_head ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_publication,public.portal_publication_head FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;

CREATE FUNCTION budograph_private.portal_publication_time(t TIMESTAMPTZ) RETURNS TEXT
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

-- Closed JSON schema below contains only ASCII field names, integral numbers and strings.
CREATE FUNCTION budograph_private.portal_publication_json(j JSONB) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jsonb_typeof(j)='object' THEN
  RETURN (SELECT '{'||coalesce(string_agg(to_jsonb(k)::text||':'||budograph_private.portal_publication_json(v),',' ORDER BY k COLLATE "C"),'')||'}' FROM jsonb_each(j) f(k,v));
 ELSIF jsonb_typeof(j)='array' THEN
  RETURN (SELECT '['||coalesce(string_agg(budograph_private.portal_publication_json(v),',' ORDER BY i),'')||']' FROM jsonb_array_elements(j) WITH ORDINALITY f(v,i));
 END IF;
 RETURN j::text;
END $$;
CREATE FUNCTION budograph_private.portal_publication_hash(j JSONB) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(budograph_private.portal_publication_json(j),'UTF8')),'hex')
$$;

CREATE FUNCTION budograph_private.portal_publication_head_locked(ev UUID) RETURNS JSONB
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h public.portal_publication_head; d TEXT;
BEGIN
 SELECT * INTO h FROM public.portal_publication_head WHERE event_id=ev FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('eventId',ev,'state','NONE','revision',0,'epoch',0); END IF;
 SELECT approval_digest INTO STRICT d FROM public.portal_publication WHERE event_id=ev AND id=h.version_id;
 RETURN jsonb_build_object('eventId',ev,'state',h.state,'revision',h.revision,'epoch',h.epoch,'versionId',h.version_id,
  'approvalDigest',d,'lastSuspendedRevision',h.last_suspended_revision,'changedAt',budograph_private.portal_publication_time(h.changed_at));
END $$;

CREATE FUNCTION budograph_private.portal_publication_actor(ev UUID,usr TEXT,sid TEXT) RETURNS JSONB
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID; binding TEXT;
BEGIN
 PERFORM budograph_private.portal_event_lock(ev);
 mid:=budograph_private.portal_member_lock(ev,usr);
 SELECT encode(sha256(convert_to(jsonb_build_array(ev,mid,usr,s.id,s."createdAt",m.xmin::text,u.xmin::text)::text,'UTF8')),'hex') INTO binding
 FROM public.session s JOIN public."user" u ON u.id=s."userId" JOIN public.event_member m ON m.event_id=ev AND m.id=mid
 WHERE s.id=sid AND s."userId"=usr AND s."expiresAt">clock_timestamp() AND s."createdAt"<=clock_timestamp()
 AND u.active FOR SHARE OF s;
 IF binding IS NULL THEN PERFORM budograph_private.portal_fail('ACCESS_UNAVAILABLE',401);END IF;
 RETURN jsonb_build_object('role','ORGANIZER','memberId',mid,'ownershipDigest',binding);
END $$;

CREATE FUNCTION budograph_private.portal_publication_receipt(ev UUID,usr TEXT,sid TEXT,k UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE a JSONB;c public.portal_control_command;
BEGIN
 a:=budograph_private.portal_publication_actor(ev,usr,sid);
 SELECT * INTO c FROM public.portal_control_command WHERE event_id=ev AND actor_member_id=(a->>'memberId')::uuid
  AND operation_kind='PUBLICATION' AND operation_key=k;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','UNKNOWN');END IF;
 RETURN jsonb_build_object('outcome','COMMITTED','operationKey',k,'fingerprint',c.fingerprint,'effect',c.effect);
END $$;

CREATE FUNCTION budograph_private.portal_publication_context(ev UUID,usr TEXT,sid TEXT,preview BOOLEAN) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE a JSONB;h JSONB;s JSONB;fresh BOOLEAN:=false;
BEGIN
 a:=budograph_private.portal_publication_actor(ev,usr,sid);
 h:=budograph_private.portal_publication_head_locked(ev);
 IF preview IS NOT TRUE THEN
  IF h->>'state'='ACTIVE' THEN
   BEGIN
    s:=budograph_private.portal_lifecycle_snapshot(ev,usr);
    SELECT approval#>>'{readSet,stamp,completeCollectionDigest}'=s->>'digest' AND retain_until>clock_timestamp()
     AND s#>>'{nativeGate,state}'='VALID' AND s#>>'{nativeEvaluation,sql_basis_digest}'=budograph_private.portal_native_basis_digest(ev)
     INTO fresh FROM public.portal_publication WHERE event_id=ev AND id=(h->>'versionId')::uuid;
   EXCEPTION WHEN SQLSTATE 'P0021' THEN fresh:=false; END;
  END IF;
  RETURN jsonb_build_object('head',h,'fresh',fresh);
 END IF;
 s:=budograph_private.portal_lifecycle_snapshot(ev,usr);
 PERFORM budograph_private.portal_assert_publication_ready(ev,usr,(s->>'programRevision')::int,(s#>>'{portal,source,attendanceEpoch}')::int);
 RETURN jsonb_build_object('head',h,'organizer',a,'source',s,'basisDigest',budograph_private.portal_native_basis_digest(ev));
END $$;

-- Independently derive the only projection the privileged writer may accept.
CREATE FUNCTION budograph_private.portal_publication_content(ev UUID,s JSONB) RETURNS JSONB
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('eventId',ev,'timeZone',s#>'{event,timezone}',
 'sessions',(SELECT jsonb_agg(jsonb_build_object('id',f->'id','title',x->'title','startAt',f->'startAt','endAt',f->'endAt',
    'practiceType',f->'practiceType','instructor',i->'label','room',z->'label') ORDER BY f->>'startAt',f->>'id')
   FROM jsonb_array_elements(s#>'{portal,program,sessions}') f
    JOIN jsonb_array_elements(s#>'{program,sessions}') x ON x->>'id'=f->>'id'
    JOIN jsonb_array_elements(s#>'{program,instructors}') i ON i->>'id'=x->>'instructorId'
    JOIN jsonb_array_elements(s#>'{program,zones}') z ON z->>'id'=x->>'zoneId'),
 'assignments',(SELECT jsonb_agg(jsonb_build_object('personId',p.id,'requestId',p.primary_request_id,
    'acceptedRevision',p.accepted_revision,'accessEpoch',p.access_epoch,'groupId',p.group_id,'clubId',p.club_id,'blockId',p.block_id,
    'sessionIds',(SELECT jsonb_agg(f->'id' ORDER BY f->>'id') FROM jsonb_array_elements(s#>'{portal,program,sessions}') f
     WHERE (f->'groupIds') ? p.group_id::text)) ORDER BY p.id)
   FROM public.portal_person p WHERE p.event_id=ev AND p.status='ACTIVE'))
$$;

CREATE FUNCTION budograph_private.portal_publication_commit(ev UUID,usr TEXT,sid TEXT,k UUID,fp TEXT,act TEXT,
 expected JSONB,confirmed BOOLEAN,why TEXT,candidate JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE prior JSONB;actor_info JSONB;mid UUID;h JSONB;ctx JSONB;s JSONB;rs JSONB;basis JSONB;content JSONB;doc JSONB;
 stamp TIMESTAMPTZ;issued TIMESTAMPTZ;deadline TIMESTAMPTZ;vid UUID;rev INTEGER;gen INTEGER;last_stop INTEGER;effect_out JSONB;
BEGIN
 prior:=budograph_private.portal_publication_receipt(ev,usr,sid,k);
 IF prior->>'outcome'='COMMITTED' THEN
  IF prior->>'fingerprint' IS DISTINCT FROM fp THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409); END IF;
  RETURN prior;
 END IF;
 IF confirmed IS NOT TRUE OR k IS NULL OR fp IS NULL OR fp!~'^[a-f0-9]{64}$' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 actor_info:=budograph_private.portal_publication_actor(ev,usr,sid);mid:=(actor_info->>'memberId')::uuid;
 h:=budograph_private.portal_publication_head_locked(ev);
 IF h IS DISTINCT FROM expected THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409); END IF;
 gen:=(h->>'epoch')::int+1;rev:=(h->>'revision')::int;vid:=(h->>'versionId')::uuid;
 IF gen>2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);END IF;
 IF act='PUBLISH' AND why IS NULL AND candidate IS NOT NULL THEN
  ctx:=budograph_private.portal_publication_context(ev,usr,sid,true);s:=ctx->'source';
  rs:=candidate->'readSet';basis:=rs->'basis';content:=budograph_private.portal_publication_content(ev,s);
  issued:=(candidate->>'issuedAt')::timestamptz;
  IF (octet_length(candidate::text)<=524288 AND octet_length(budograph_private.portal_publication_json(candidate))<=262144
   AND isfinite(issued) AND (candidate->>'expiresAt')::timestamptz=issued+interval '5 minutes'
   AND (rev=0 OR issued>=(h->>'changedAt')::timestamptz)
   AND candidate->>'kind'='CANDIDATE' AND candidate->>'actualAttendance'='NOT_EVALUATED'
   AND candidate->>'nativeValidation'='VALID' AND candidate->'head'=h AND candidate->'organizer'=actor_info
   AND candidate->'content'=content AND rs->>'contentDigest'=budograph_private.portal_publication_hash(content)
   AND rs->'stamp'=s#>'{portal,source}' AND rs->'gateVersion'=s#>'{nativeGate,version}'
   AND rs->>'sourceDigest'~'^[a-f0-9]{64}$' AND rs->>'impactDigest'~'^[a-f0-9]{64}$' AND rs->>'nativeDigest'~'^[a-f0-9]{64}$'
   AND rs-ARRAY['stamp','gateVersion','sourceDigest','impactDigest','nativeDigest','contentDigest','basis']='{}'::jsonb
   AND basis->>'engineDigest'~'^[a-f0-9]{64}$' AND basis=jsonb_build_object('eventId',ev,'contractId',s#>'{nativeGate,contract_id}',
     'evaluationId',s#>'{nativeGate,evaluation_id}','currentSqlBasisDigest',ctx->'basisDigest','engineDigest',basis->'engineDigest')
   AND jsonb_array_length(content->'assignments') BETWEEN 1 AND 60
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(content->'assignments') x WHERE jsonb_typeof(x->'sessionIds') IS DISTINCT FROM 'array')
  ) IS NOT TRUE THEN PERFORM budograph_private.portal_fail('PUBLICATION_BLOCKED',409); END IF;
  deadline:=budograph_private.portal_event_deadline(ev);
  stamp:=date_trunc('milliseconds',clock_timestamp());
  IF issued>stamp OR issued+interval '5 minutes'<=stamp OR deadline<=stamp THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409);END IF;
  last_stop:=coalesce((h->>'lastSuspendedRevision')::int,0);
  rev:=rev+1;vid:=gen_random_uuid();
  doc:=jsonb_build_object('kind','APPROVED','versionId',vid,'revision',rev,'priorHead',h,'previewOrganizer',actor_info,
   'approvedByMemberId',mid,'validatedAt',budograph_private.portal_publication_time(issued),
   'publishedAt',budograph_private.portal_publication_time(stamp),'nativeValidation','VALID','readSet',rs,'content',content);
  INSERT INTO public.portal_publication(event_id,id,revision,previous_id,program_revision,attendance_epoch,approver,approved_at,retain_until,approval,approval_digest)
   VALUES(ev,vid,rev,(h->>'versionId')::uuid,(s->>'programRevision')::int,(s#>>'{portal,source,attendanceEpoch}')::int,
    mid,stamp,deadline,doc,budograph_private.portal_publication_hash(doc));
  IF rev=1 THEN
   INSERT INTO public.portal_publication_head(event_id,version_id,revision,epoch,state,last_suspended_revision,changed_at,actor)
   VALUES(ev,vid,rev,gen,'ACTIVE',last_stop,stamp,mid);
  ELSE
   UPDATE public.portal_publication_head SET version_id=vid,revision=rev,epoch=gen,state='ACTIVE',changed_at=stamp,actor=mid,reason=NULL
    WHERE event_id=ev AND epoch=gen-1 AND version_id=(h->>'versionId')::uuid;
   IF NOT FOUND THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409); END IF;
  END IF;
 ELSIF act='SUSPEND' AND candidate IS NULL AND why IN ('SAFETY','SCHEDULE_ERROR','EMERGENCY') THEN
  UPDATE public.portal_publication_head SET state='SUSPENDED',epoch=gen,changed_at=date_trunc('milliseconds',clock_timestamp()),
   actor=mid,reason=why,last_suspended_revision=rev WHERE event_id=ev AND state='ACTIVE' AND version_id=vid AND epoch=gen-1;
  IF NOT FOUND THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409); END IF;
 ELSE PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 PERFORM budograph_private.portal_publication_actor(ev,usr,sid);
 IF act='PUBLISH' AND clock_timestamp()>=issued+interval '5 minutes' THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409);END IF;
 effect_out:=jsonb_build_object('action',act,'versionId',vid,'revision',rev,'epoch',gen,'state',CASE WHEN act='PUBLISH' THEN 'ACTIVE' ELSE 'SUSPENDED' END);
 PERFORM budograph_private.portal_control_save(ev,mid,NULL,'PUBLICATION',k,fp,effect_out);
 RETURN budograph_private.portal_publication_receipt(ev,usr,sid,k);
END $$;

-- Internal trusted backend only. No person selector or historical lookup.
CREATE FUNCTION budograph_private.portal_publication_self(ev UUID,session_hash TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE access_fact JSONB;person public.portal_person;h JSONB;approved public.portal_publication;owner_id TEXT;s JSONB;
BEGIN
 access_fact:=budograph_private.portal_access_state(ev,session_hash,true);
 SELECT p.* INTO person FROM public.portal_person p JOIN public.portal_registration r
  ON r.event_id=p.event_id AND r.id=p.primary_request_id AND r.canonical_person_id=p.id
  WHERE p.event_id=ev AND p.primary_request_id=(access_fact->>'requestId')::uuid AND p.accepted_request_id=p.primary_request_id FOR UPDATE OF p;
 IF NOT FOUND OR person.status<>'ACTIVE' THEN PERFORM budograph_private.portal_fail('ACCESS_UNAVAILABLE',401);END IF;
 IF EXISTS(SELECT FROM public.portal_registration r JOIN public.portal_registration_revision v
   ON v.event_id=r.event_id AND v.request_id=r.id AND v.revision=r.pending_revision
   WHERE r.event_id=ev AND r.id=person.primary_request_id AND v.kind='WITHDRAWAL') THEN RETURN jsonb_build_object('hidden','WITHDRAWAL_PENDING');END IF;
 h:=budograph_private.portal_publication_head_locked(ev);
 IF h->>'state'='NONE' THEN RETURN jsonb_build_object('hidden','NO_PUBLICATION');END IF;
 IF h->>'state'='SUSPENDED' THEN RETURN jsonb_build_object('hidden','SUSPENDED');END IF;
 SELECT * INTO STRICT approved FROM public.portal_publication WHERE event_id=ev AND id=(h->>'versionId')::uuid;
 SELECT user_id INTO owner_id FROM public.event_member WHERE event_id=ev AND id=approved.approver;
 IF approved.retain_until<=clock_timestamp() OR owner_id IS NULL THEN RETURN jsonb_build_object('hidden','STALE');END IF;
 -- Reuse the locked 0024 reader only while the original approver is still authorized.
 BEGIN
  s:=budograph_private.portal_lifecycle_snapshot(ev,owner_id);
 EXCEPTION WHEN SQLSTATE 'P0021' THEN RETURN jsonb_build_object('hidden','STALE');END;
 access_fact:=budograph_private.portal_access_state(ev,session_hash,false);
 RETURN jsonb_build_object('head',h,'approval',approved.approval,'source',s,'basisDigest',budograph_private.portal_native_basis_digest(ev),
  'participant',jsonb_build_object('access','VERIFIED','eventId',ev,'personId',person.id,'requestId',person.primary_request_id,
   'acceptedRevision',person.accepted_revision,'accessEpoch',person.access_epoch,'expiresAt',
    budograph_private.portal_publication_time((access_fact->>'expiresAt')::timestamptz)));
END $$;

DO $$ DECLARE f regprocedure; BEGIN
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='budograph_private' AND starts_with(p.proname,'portal_publication_') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,budograph_runtime,anon,authenticated,service_role',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION budograph_private.portal_publication_context(UUID,TEXT,TEXT,BOOLEAN),
 budograph_private.portal_publication_receipt(UUID,TEXT,TEXT,UUID),
 budograph_private.portal_publication_commit(UUID,TEXT,TEXT,UUID,TEXT,TEXT,JSONB,BOOLEAN,TEXT,JSONB),
 budograph_private.portal_publication_self(UUID,TEXT) TO budograph_runtime;
