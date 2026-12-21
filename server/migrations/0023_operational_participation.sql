-- SPDX-License-Identifier: GPL-3.0-only
-- NOIT-03D.1A. Local synthetic backend only; no lifecycle or feature activation.
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$ BEGIN
 IF current_user<>'budograph_migrator' OR session_user<>'postgres' OR current_database()<>'postgres' THEN
  RAISE EXCEPTION 'Verified isolated migrator identity required.';
 END IF;
END $$;

ALTER TABLE public.portal_event_state DROP CONSTRAINT portal_event_state_attendance_mode_check;
ALTER TABLE public.portal_event_state ADD CONSTRAINT portal_attendance_mode_v6 CHECK(attendance_mode IN ('MANUAL','DERIVED'));
ALTER TABLE public.portal_registration
 ADD COLUMN canonical_person_id UUID,
 DROP CONSTRAINT portal_registration_last_decision_check,
 DROP CONSTRAINT portal_management_root_state,
 DROP CONSTRAINT portal_registration_latest_revision_check,
 DROP CONSTRAINT portal_registration_pending_revision_check,
 ADD CONSTRAINT portal_last_decision_v6 CHECK(last_decision IN ('NONE','REJECTED','ACCEPTED','DUPLICATE','REMOVED')),
 ADD CONSTRAINT portal_latest_revision_v6 CHECK(latest_revision BETWEEN 1 AND 33),
 ADD CONSTRAINT portal_pending_revision_v6 CHECK(pending_revision BETWEEN 1 AND 33),
 ADD CONSTRAINT portal_root_state_v6 CHECK(
  (workflow='DRAFT' AND latest_revision IS NULL AND pending_revision IS NULL AND last_decision='NONE' AND prepared_review IS NULL AND canonical_person_id IS NULL)
  OR (workflow='PENDING' AND latest_revision IS NOT NULL AND pending_revision IS NOT NULL AND pending_revision=latest_revision AND prepared_review IS NULL)
  OR (workflow='READY_FOR_CUTOVER' AND latest_revision IS NOT NULL AND pending_revision IS NOT NULL AND pending_revision=latest_revision AND prepared_review IS NOT NULL)
  OR (workflow='CLOSED' AND latest_revision IS NOT NULL AND pending_revision IS NULL AND last_decision<>'NONE' AND prepared_review IS NULL));

CREATE TABLE public.portal_person (
 event_id UUID NOT NULL REFERENCES public.portal_event_state(event_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 id UUID NOT NULL,
 version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483646),
 status TEXT NOT NULL CHECK(status IN ('ACTIVE','REMOVED')),
 primary_request_id UUID NOT NULL,
 accepted_request_id UUID NOT NULL,
 accepted_revision INTEGER NOT NULL CHECK(accepted_revision BETWEEN 1 AND 32),
 group_id UUID NOT NULL, club_id UUID NOT NULL, block_id UUID NOT NULL,
 access_epoch INTEGER NOT NULL CHECK(access_epoch BETWEEN 1 AND 2147483646),
 confirmed_by_member_id UUID NOT NULL,
 confirmed_at TIMESTAMPTZ NOT NULL CHECK(isfinite(confirmed_at)),
 removed_at TIMESTAMPTZ CHECK(isfinite(removed_at)),
 removal_reason TEXT CHECK(removal_reason IN ('WITHDRAWAL','ORGANIZER_REMOVAL','DUPLICATE_RESOLUTION')),
 PRIMARY KEY(event_id,id), UNIQUE(event_id,primary_request_id),
 FOREIGN KEY(event_id,primary_request_id) REFERENCES public.portal_registration(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(event_id,accepted_request_id,accepted_revision) REFERENCES public.portal_registration_revision(event_id,request_id,revision) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(event_id,confirmed_by_member_id) REFERENCES public.event_member(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK(primary_request_id=accepted_request_id),
 CHECK((status='ACTIVE' AND removed_at IS NULL AND removal_reason IS NULL)
  OR (status='REMOVED' AND removed_at IS NOT NULL AND removed_at>=confirmed_at AND removal_reason IS NOT NULL))
);
ALTER TABLE public.portal_registration ADD CONSTRAINT portal_canonical_person_v6
 FOREIGN KEY(event_id,canonical_person_id) REFERENCES public.portal_person(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.portal_person ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_person FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;
CREATE INDEX portal_person_active_group ON public.portal_person(event_id,group_id,id) WHERE status='ACTIVE';
CREATE TRIGGER portal_event_lock BEFORE INSERT OR UPDATE OR DELETE ON public.portal_person
 FOR EACH ROW EXECUTE FUNCTION public.portal_intake_lock_event();

-- Physical reserve, not a participant WITHDRAWAL endpoint. The 33rd revision
-- can only be the first withdrawal after 32 non-withdrawal submitted revisions.
ALTER TABLE public.portal_registration_revision
 DROP CONSTRAINT portal_registration_revision_revision_check,
 DROP CONSTRAINT portal_registration_revision_kind_check,
 DROP CONSTRAINT portal_registration_revision_declaration_check,
 DROP CONSTRAINT portal_registration_revision_base_participation_version_check,
 DROP CONSTRAINT portal_registration_revision_check,
 ALTER COLUMN declaration DROP NOT NULL,
 ADD CONSTRAINT portal_revision_number_v6 CHECK(revision BETWEEN 1 AND 33),
 ADD CONSTRAINT portal_revision_kind_v6 CHECK(kind IN ('INITIAL','CORRECTION','WITHDRAWAL')),
 ADD CONSTRAINT portal_revision_content_v6 CHECK(
  (kind='WITHDRAWAL' AND declaration IS NULL AND base_participation_version IS NOT NULL AND base_participation_version BETWEEN 1 AND 2147483646)
  OR (kind IN ('INITIAL','CORRECTION') AND revision<=32 AND declaration IS NOT NULL
   AND octet_length(declaration::text)<=8192 AND public.portal_initial_declaration_valid(declaration)
   AND ((kind='INITIAL' AND base_participation_version IS NULL) OR (kind='CORRECTION' AND base_participation_version IS NOT NULL AND base_participation_version BETWEEN 1 AND 2147483646)))),
 ADD CONSTRAINT portal_revision_notice_v6 CHECK(notice_version=config_version_seen
  AND (kind='WITHDRAWAL' OR declaration->'noticeVersion'=to_jsonb(notice_version)));
CREATE UNIQUE INDEX portal_first_withdrawal_v6 ON public.portal_registration_revision(event_id,request_id) WHERE kind='WITHDRAWAL';
CREATE TRIGGER portal_revision_immutable_v6 BEFORE UPDATE OR DELETE OR TRUNCATE ON public.portal_registration_revision
 FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation();
ALTER TABLE public.portal_command DROP CONSTRAINT portal_command_effect_revision_check;
ALTER TABLE public.portal_command ADD CONSTRAINT portal_command_effect_revision_v6 CHECK(effect_revision BETWEEN 1 AND 33);

CREATE OR REPLACE FUNCTION public.portal_intake_check_roots() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ev UUID;rid UUID;r RECORD;n BIGINT;lo INTEGER;hi INTEGER;cfg INTEGER;ordinary BIGINT;withdrawals BIGINT;
BEGIN
 IF TG_OP='DELETE' THEN ev:=OLD.event_id; ELSE ev:=NEW.event_id; END IF;
 IF TG_TABLE_NAME='portal_registration' THEN
  IF TG_OP='DELETE' THEN rid:=OLD.id; ELSE rid:=NEW.id; END IF;
 ELSIF TG_TABLE_NAME='portal_registration_revision' THEN
  IF TG_OP='DELETE' THEN rid:=OLD.request_id; ELSE rid:=NEW.request_id; END IF;
 END IF;
 SELECT config_version INTO cfg FROM public.portal_event_state WHERE event_id=ev;
 FOR r IN SELECT * FROM public.portal_registration WHERE event_id=ev AND (rid IS NULL OR id=rid) LOOP
  SELECT count(*),min(revision),max(revision),count(*) FILTER(WHERE kind<>'WITHDRAWAL'),count(*) FILTER(WHERE kind='WITHDRAWAL')
   INTO n,lo,hi,ordinary,withdrawals FROM public.portal_registration_revision WHERE event_id=ev AND request_id=r.id;
  IF ordinary>32 OR withdrawals>1 OR n>33 OR (n>0 AND (lo<>1 OR hi<>n)) OR r.latest_revision IS DISTINCT FROM hi
   OR EXISTS(SELECT 1 FROM public.portal_registration_revision WHERE event_id=ev AND request_id=r.id AND config_version_seen>cfg)
   OR EXISTS(SELECT 1 FROM (SELECT created_at,lag(created_at) OVER(ORDER BY revision) previous
    FROM public.portal_registration_revision WHERE event_id=ev AND request_id=r.id) times WHERE created_at<previous) THEN
   RAISE EXCEPTION 'Invalid contiguous portal revision state.' USING ERRCODE='23514';
  END IF;
 END LOOP;
 RETURN NULL;
END $$;

ALTER TABLE public.portal_control_command DROP CONSTRAINT portal_control_kind_v5,DROP CONSTRAINT portal_control_actor_v5;
ALTER TABLE public.portal_control_command
 ADD CONSTRAINT portal_control_kind_v6 CHECK(operation_kind IN ('CONFIGURE','AVAILABILITY','REFRESH','LOGOUT','REVOKE_ACCESS','REVIEW_BATCH','CUTOVER')),
 ADD CONSTRAINT portal_control_actor_v6 CHECK(
  (actor_kind='ORGANIZER' AND actor_member_id IS NOT NULL AND actor_session_id IS NULL AND actor_session_kind IS NULL
   AND operation_kind IN ('CONFIGURE','AVAILABILITY','REVOKE_ACCESS','REVIEW_BATCH','CUTOVER'))
  OR (actor_kind='SESSION' AND actor_member_id IS NULL AND actor_session_id IS NOT NULL AND actor_session_kind IS NOT DISTINCT FROM 'SESSION' AND operation_kind IN ('REFRESH','LOGOUT')));

-- Relevant existing writers retain their MANUAL behavior. Every guarded table
-- joins the same Event gate; no task/template/clear/native algorithm changes.
CREATE FUNCTION budograph_private.portal_derived_writer_guard() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ev UUID;previous UUID;
BEGIN
 IF TG_TABLE_NAME='event' THEN
  IF TG_OP='DELETE' THEN ev:=OLD.id;ELSE ev:=NEW.id;END IF;
  IF TG_OP='UPDATE' THEN previous:=OLD.id;END IF;
 ELSE
  IF TG_OP='DELETE' THEN ev:=OLD.event_id;ELSE ev:=NEW.event_id;END IF;
  IF TG_OP='UPDATE' THEN previous:=OLD.event_id;END IF;
 END IF;
 PERFORM id FROM public.event WHERE id IN (ev,previous) ORDER BY id FOR SHARE;
 IF EXISTS(SELECT 1 FROM public.portal_event_state WHERE event_id IN (ev,previous) AND attendance_mode='DERIVED') THEN
  PERFORM budograph_private.portal_fail('DERIVED_WRITER_BLOCKED',409);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;ELSE RETURN NEW;END IF;
END $$;
DO $$ DECLARE tab TEXT;BEGIN
 FOREACH tab IN ARRAY ARRAY['event','task','seminar_program','seminar_task_link','seminar_response','seminar_decision','seminar_receipt'] LOOP
  EXECUTE format('CREATE TRIGGER portal_derived_writer_v6 BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_derived_writer_guard()',tab);
 END LOOP;
END $$;

CREATE FUNCTION budograph_private.portal_derived_config_guard() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.attendance_mode='DERIVED' AND (TG_OP='DELETE' OR NEW.attendance_mode<>'DERIVED'
  OR (to_jsonb(NEW)-ARRAY['availability','config_version','request_epoch','public_entry_enabled'])
   IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['availability','config_version','request_epoch','public_entry_enabled'])) THEN
  PERFORM budograph_private.portal_fail('DERIVED_WRITER_BLOCKED',409);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;ELSE RETURN NEW;END IF;
END $$;
CREATE TRIGGER portal_derived_config_v6 BEFORE UPDATE OR DELETE ON public.portal_event_state
 FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_derived_config_guard();

CREATE FUNCTION budograph_private.portal_participation_consistency() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ev UUID;s public.portal_event_state;doc JSONB;
BEGIN
 IF TG_OP='DELETE' THEN ev:=OLD.event_id;ELSE ev:=NEW.event_id;END IF;
 SELECT * INTO s FROM public.portal_event_state WHERE event_id=ev;
 IF s.event_id IS NULL THEN RETURN NULL;END IF;
 SELECT document INTO doc FROM public.seminar_program WHERE event_id=ev;
 IF (SELECT count(*) FROM public.portal_person WHERE event_id=ev AND status='ACTIVE')>60
  OR (s.attendance_mode='MANUAL' AND EXISTS(SELECT 1 FROM public.portal_person WHERE event_id=ev AND status='ACTIVE')) THEN
  PERFORM budograph_private.portal_fail('PARTICIPATION_INCONSISTENT',409);
 END IF;
 IF s.attendance_mode='DERIVED' AND (
  EXISTS(SELECT 1 FROM public.portal_person p JOIN public.portal_registration r ON r.event_id=p.event_id AND r.id=p.primary_request_id
   JOIN public.portal_registration_revision v ON v.event_id=p.event_id AND v.request_id=p.accepted_request_id AND v.revision=p.accepted_revision
   WHERE p.event_id=ev AND p.status='ACTIVE' AND (r.canonical_person_id IS DISTINCT FROM p.id OR r.last_decision NOT IN ('ACCEPTED','DUPLICATE')
    OR p.block_id<>s.block_id OR NOT p.group_id=ANY(s.allowed_group_ids)
    OR v.declaration->>'clubId' IS DISTINCT FROM p.club_id::text OR v.declaration->>'blockId' IS DISTINCT FROM p.block_id::text
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(doc->'groups') g WHERE g->>'id'=p.group_id::text AND g->>'clubId'=p.club_id::text)))
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(doc->'groups') g WHERE (g->>'expectedHeadcount')::integer IS DISTINCT FROM
   (SELECT count(*)::integer FROM public.portal_person WHERE event_id=ev AND status='ACTIVE' AND group_id::text=g->>'id'))
  OR EXISTS(SELECT 1 FROM public.portal_registration r WHERE r.event_id=ev AND r.canonical_person_id IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM public.portal_person p WHERE p.event_id=ev AND p.id=r.canonical_person_id))) THEN
  PERFORM budograph_private.portal_fail('PARTICIPATION_INCONSISTENT',409);
 END IF;
 RETURN NULL;
END $$;
DO $$ DECLARE tab TEXT;BEGIN
 FOREACH tab IN ARRAY ARRAY['portal_person','portal_registration','portal_registration_revision','portal_event_state','seminar_program'] LOOP
  EXECUTE format('CREATE CONSTRAINT TRIGGER portal_participation_consistent_v6 AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_participation_consistency()',tab);
 END LOOP;
END $$;

CREATE FUNCTION budograph_private.portal_cutover_receipt(p_event UUID,p_user TEXT,p_key UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID;c public.portal_control_command;
BEGIN
 PERFORM budograph_private.portal_event_lock(p_event);
 mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT * INTO c FROM public.portal_control_command WHERE event_id=p_event AND actor_member_id=mid AND operation_kind='CUTOVER' AND operation_key=p_key;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','UNKNOWN');END IF;
 RETURN jsonb_build_object('outcome','COMMITTED','operationKey',p_key,'intentFingerprint',c.fingerprint,'effect',c.effect);
END $$;

CREATE FUNCTION budograph_private.portal_participation_snapshot(p_event UUID,p_user TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e public.event;mid UUID;s public.portal_event_state;doc JSONB;pr INTEGER;roots JSONB;persons JSONB;tasks JSONB;links JSONB;
 config JSONB;facts JSONB;requests JSONB;admissions JSONB;payload JSONB;
BEGIN
 e:=budograph_private.portal_event_lock(p_event);mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT document,revision INTO doc,pr FROM public.seminar_program WHERE event_id=p_event FOR UPDATE;
 SELECT * INTO s FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 IF s.event_id IS NULL OR pr IS NULL THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404);END IF;
 PERFORM id FROM public.portal_registration WHERE event_id=p_event ORDER BY id FOR UPDATE;
 PERFORM id FROM public.portal_person WHERE event_id=p_event ORDER BY id FOR UPDATE;
 IF s.attendance_mode<>'MANUAL' OR s.source_program_revision IS DISTINCT FROM pr OR s.source_event_version IS DISTINCT FROM e.version
  OR EXISTS(SELECT 1 FROM public.portal_registration WHERE event_id=p_event AND pending_revision IS NOT NULL AND workflow<>'READY_FOR_CUTOVER') THEN
  PERFORM budograph_private.portal_fail('RECONCILIATION_REQUIRED',409);
 END IF;
 IF EXISTS(SELECT 1 FROM public.portal_registration r WHERE r.event_id=p_event AND r.workflow='READY_FOR_CUTOVER'
  AND jsonb_array_length(budograph_private.portal_review_candidate(p_event,r.id,(r.prepared_review->>'groupId')::uuid,
   coalesce((r.prepared_review->>'distinctPersonAcknowledged')::boolean,false))->'reasons')<>0) THEN
  PERFORM budograph_private.portal_fail('STALE_REVIEW',409);
 END IF;
 PERFORM id FROM public.task WHERE event_id=p_event AND deleted_at IS NULL ORDER BY id FOR SHARE;
 PERFORM session_id FROM public.seminar_task_link WHERE event_id=p_event ORDER BY session_id,task_id FOR SHARE;
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) INTO roots FROM public.portal_registration r WHERE event_id=p_event;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'eventId',p.event_id,'version',p.version,'status',p.status,
  'primaryRequestId',p.primary_request_id,'acceptedRequestId',p.accepted_request_id,'acceptedRevision',p.accepted_revision,
  'groupId',p.group_id,'clubId',p.club_id,'blockId',p.block_id,'accessEpoch',p.access_epoch,'confirmedByMemberId',p.confirmed_by_member_id,
  'confirmedAt',to_char(p.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'removedAt',CASE WHEN p.removed_at IS NULL THEN NULL ELSE to_char(p.removed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,'removalReason',p.removal_reason) ORDER BY p.id),'[]'::jsonb)
  INTO persons FROM public.portal_person p WHERE p.event_id=p_event;
 SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]'::jsonb) INTO tasks FROM public.task t WHERE event_id=p_event AND deleted_at IS NULL;
 SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.session_id,l.task_id),'[]'::jsonb) INTO links FROM public.seminar_task_link l WHERE event_id=p_event;
 config:=jsonb_build_object('eventId',p_event,'version',s.config_version,'availability',s.availability,'attendanceMode',s.attendance_mode,
  'block',jsonb_build_object('id',s.block_id,'startAt',to_char(s.block_start_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'endAt',to_char(s.block_end_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'label',s.block_label),
  'allowedGroupIds',s.allowed_group_ids,'disciplineKey',s.discipline_key,'fieldPolicy',s.field_policy);
 facts:=jsonb_build_object('event',jsonb_build_object('id',p_event,'version',e.version,'startDate',e.start_date,'endDate',e.end_date,'timeZone',e.timezone),
  'revision',pr,'groups',doc->'groups','clubs',doc->'clubs','sessions',
  (SELECT coalesce(jsonb_agg(jsonb_build_object('id',v->'id','groupIds',v->'groupIds','practiceType',v->'practiceType',
   'startAt',to_char(((v->>'startLocal')::timestamp AT TIME ZONE e.timezone) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'endAt',to_char(((v->>'endLocal')::timestamp AT TIME ZONE e.timezone) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY v->>'id'),'[]'::jsonb) FROM jsonb_array_elements(doc->'sessions') v),
  'equipmentRules',jsonb_build_array(jsonb_build_object('practiceType','jo','equipmentType','jo','unitsPerParticipant',1),jsonb_build_object('practiceType','bokken','equipmentType','bokken','unitsPerParticipant',1)));
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'eventId',r.event_id,'version',r.version,'workflow',r.workflow,
  'pendingRevision',r.pending_revision,'canonicalPersonId',r.canonical_person_id,'lastDecision',r.last_decision,
  'suspectedDuplicate',jsonb_array_length(budograph_private.portal_review_candidate(p_event,r.id,(r.prepared_review->>'groupId')::uuid,coalesce((r.prepared_review->>'distinctPersonAcknowledged')::boolean,false))->'duplicates')>0,
  'review',r.prepared_review,'revisions',(SELECT coalesce(jsonb_agg(jsonb_build_object('revision',v.revision,'kind',v.kind,'declaration',v.declaration,
   'baseParticipationVersion',v.base_participation_version,'createdAt',to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'configVersionSeen',v.config_version_seen) ORDER BY v.revision),'[]'::jsonb)
   FROM public.portal_registration_revision v WHERE v.event_id=p_event AND v.request_id=r.id)) ORDER BY r.id),'[]'::jsonb)
  INTO requests FROM public.portal_registration r WHERE r.event_id=p_event AND r.workflow='READY_FOR_CUTOVER';
 SELECT coalesce(jsonb_agg(jsonb_build_object('requestId',v.request_id,'revision',v.revision,'contractId',a.contract_id,'currentContractId',s.registration_contract_id,
  'admittedConfig',c.config||jsonb_build_object('eventId',p_event,'version',a.admitted_notice_version,'availability','OPEN','attendanceMode','MANUAL')) ORDER BY v.request_id,v.revision),'[]'::jsonb)
  INTO admissions FROM public.portal_registration_revision v JOIN public.portal_revision_admission a ON a.event_id=v.event_id AND a.request_id=v.request_id AND a.revision=v.revision
  JOIN public.portal_registration_contract c ON c.event_id=a.event_id AND c.id=a.contract_id
  WHERE v.event_id=p_event AND a.admitted_notice_version=v.notice_version;
 payload:=jsonb_build_object('event',to_jsonb(e),'program',doc,'programRevision',pr,'state',to_jsonb(s),'roots',roots,'people',persons,'tasks',tasks,'links',links,
  'requests',requests,'admissions',admissions);
 IF octet_length(payload::text)>67108864 THEN PERFORM budograph_private.portal_fail('ROSTER_LIMIT',409);END IF;
 RETURN jsonb_build_object('digest',encode(sha256(convert_to(payload::text,'UTF8')),'hex'),'memberId',mid,
  'now',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'event',to_jsonb(e),'program',doc,'programRevision',pr,'tasks',tasks,'links',links,
  'portal',jsonb_build_object('completeness','COMPLETE','config',config,'requests',requests,'people',persons,'program',facts,
   -- The digest above retains the full collection, including rejected roots.
   -- Candidate evidence must belong to the exact returned READY request slice.
   'admissionContracts',(SELECT coalesce(jsonb_agg(a ORDER BY a->>'requestId',(a->>'revision')::integer),'[]'::jsonb)
    FROM jsonb_array_elements(admissions) a WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(requests) candidate_request WHERE candidate_request->>'id'=a->>'requestId')),
   'source',jsonb_build_object('eventId',p_event,'eventVersion',e.version,'configVersion',s.config_version,'requestEpoch',s.request_epoch,'attendanceEpoch',s.attendance_epoch,
    'programRevision',pr,'completeCollectionDigest',encode(sha256(convert_to(payload::text,'UTF8')),'hex'))));
END $$;

CREATE FUNCTION budograph_private.portal_cutover(p_event UUID,p_user TEXT,p_key UUID,p_fingerprint TEXT,p_source TEXT,p_counts JSONB,p_complete BOOLEAN,p_discrepancies BOOLEAN) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior JSONB;snapshot JSONB;s public.portal_event_state;mid UUID;pr INTEGER;doc JSONB;new_groups JSONB;counts JSONB;n INTEGER;edges INTEGER;cutover_root public.portal_registration;cutover_revision public.portal_registration_revision;review JSONB;candidate JSONB;effect JSONB;
BEGIN
 prior:=budograph_private.portal_cutover_receipt(p_event,p_user,p_key);
 IF prior->>'outcome'='COMMITTED' THEN
  IF prior->>'intentFingerprint' IS DISTINCT FROM p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409);END IF;
  RETURN prior;
 END IF;
 IF p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_source IS NULL OR p_source !~ '^[a-f0-9]{64}$' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400);END IF;
 snapshot:=budograph_private.portal_participation_snapshot(p_event,p_user);
 IF snapshot->>'digest' IS DISTINCT FROM p_source THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409);END IF;
 mid:=(snapshot->>'memberId')::uuid;pr:=(snapshot->>'programRevision')::integer;doc:=snapshot->'program';
 SELECT * INTO s FROM public.portal_event_state WHERE event_id=p_event;
 IF s.attendance_mode<>'MANUAL' OR p_complete IS DISTINCT FROM TRUE OR p_discrepancies IS DISTINCT FROM TRUE
  OR EXISTS(SELECT 1 FROM public.portal_person WHERE event_id=p_event)
  OR EXISTS(SELECT 1 FROM public.portal_registration WHERE event_id=p_event AND pending_revision IS NOT NULL AND workflow<>'READY_FOR_CUTOVER')
  OR s.source_program_revision IS DISTINCT FROM pr OR s.source_event_version IS DISTINCT FROM (snapshot->'event'->>'version')::integer THEN
  PERFORM budograph_private.portal_fail('RECONCILIATION_REQUIRED',409);
 END IF;
 SELECT count(*) INTO n FROM public.portal_registration WHERE event_id=p_event AND workflow='READY_FOR_CUTOVER';
 IF n<1 OR n>60 OR jsonb_array_length(doc->'groups')<>cardinality(s.allowed_group_ids) OR jsonb_array_length(doc->'sessions')>6 THEN PERFORM budograph_private.portal_fail('ROSTER_LIMIT',409);END IF;
 IF (SELECT count(DISTINCT prepared_review->>'personId') FROM public.portal_registration WHERE event_id=p_event AND workflow='READY_FOR_CUTOVER')<>n THEN
  PERFORM budograph_private.portal_fail('DUPLICATE_REVIEW_REQUIRED',409);
 END IF;
 FOR cutover_root IN SELECT * FROM public.portal_registration WHERE event_id=p_event AND workflow='READY_FOR_CUTOVER' ORDER BY id LOOP
  review:=cutover_root.prepared_review;
  SELECT * INTO cutover_revision FROM public.portal_registration_revision WHERE event_id=p_event AND request_id=cutover_root.id AND revision=cutover_root.pending_revision;
  candidate:=budograph_private.portal_review_candidate(p_event,cutover_root.id,(review->>'groupId')::uuid,(review->>'distinctPersonAcknowledged')::boolean);
  IF cutover_revision.kind<>'INITIAL' OR cutover_root.canonical_person_id IS NOT NULL OR jsonb_array_length(candidate->'reasons')<>0
   OR (review->>'requestRevision')::integer IS DISTINCT FROM cutover_root.pending_revision
   OR (review->>'configVersion')::integer IS DISTINCT FROM s.config_version OR (review->>'programRevision')::integer IS DISTINCT FROM pr
   OR review->>'resolution' NOT IN ('NEW','DISTINCT') THEN PERFORM budograph_private.portal_fail('STALE_REVIEW',409);END IF;
 END LOOP;
 SELECT jsonb_agg(jsonb_build_object('groupId',g->'id','count',(SELECT count(*) FROM public.portal_registration r
  WHERE r.event_id=p_event AND r.workflow='READY_FOR_CUTOVER' AND r.prepared_review->>'groupId'=g->>'id')) ORDER BY g->>'id')
  INTO counts FROM jsonb_array_elements(doc->'groups') g;
 IF counts IS DISTINCT FROM p_counts THEN PERFORM budograph_private.portal_fail('PARTICIPATION_INCONSISTENT',409);END IF;
 IF s.config_version>=2147483646 OR s.request_epoch>=2147483646 OR s.attendance_epoch>=2147483646 OR pr>=2147483646
  OR EXISTS(SELECT 1 FROM public.portal_registration WHERE event_id=p_event AND workflow='READY_FOR_CUTOVER' AND version>=2147483646) THEN
  PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);
 END IF;
 INSERT INTO public.portal_person(event_id,id,version,status,primary_request_id,accepted_request_id,accepted_revision,group_id,club_id,block_id,access_epoch,confirmed_by_member_id,confirmed_at)
 SELECT p_event,(r.prepared_review->>'personId')::uuid,1,'ACTIVE',r.id,r.id,r.pending_revision,(r.prepared_review->>'groupId')::uuid,
  (v.declaration->>'clubId')::uuid,(v.declaration->>'blockId')::uuid,1,mid,clock_timestamp()
 FROM public.portal_registration r JOIN public.portal_registration_revision v ON v.event_id=r.event_id AND v.request_id=r.id AND v.revision=r.pending_revision
 WHERE r.event_id=p_event AND r.workflow='READY_FOR_CUTOVER' ORDER BY r.id;
 UPDATE public.portal_registration SET canonical_person_id=(prepared_review->>'personId')::uuid,version=version+1,
  workflow='CLOSED',pending_revision=NULL,last_decision='ACCEPTED',prepared_review=NULL WHERE event_id=p_event AND workflow='READY_FOR_CUTOVER';
 SELECT jsonb_agg(g.value||jsonb_build_object('expectedHeadcount',(SELECT c->'count' FROM jsonb_array_elements(counts) c WHERE c->>'groupId'=g.value->>'id')) ORDER BY g.ordinality)
  INTO new_groups FROM jsonb_array_elements(doc->'groups') WITH ORDINALITY g(value,ordinality);
 UPDATE public.seminar_program SET document=jsonb_set(doc,'{groups}',new_groups),revision=revision+1,updated_at=clock_timestamp() WHERE event_id=p_event;
 UPDATE public.portal_event_state SET attendance_mode='DERIVED',config_version=config_version+1,request_epoch=request_epoch+1,attendance_epoch=attendance_epoch+1,
  source_program_revision=pr+1 WHERE event_id=p_event;
 -- Current source pin advances atomically; immutable registration/admission and
 -- notice rows keep their original bytes. Public entry/availability stay intact.
 SELECT coalesce(sum((c->>'count')::integer),0)::integer INTO edges FROM jsonb_array_elements(doc->'sessions') ss
  CROSS JOIN LATERAL jsonb_array_elements(counts) c WHERE ss->'groupIds' ? (c->>'groupId');
 effect:=jsonb_build_object('active',n,'counts',counts,'uniqueEdges',edges,'programRevision',pr+1,'attendanceEpoch',s.attendance_epoch+1,'sourceDigest',p_source);
 PERFORM budograph_private.portal_control_save(p_event,mid,NULL,'CUTOVER',p_key,p_fingerprint,effect);
 RETURN budograph_private.portal_cutover_receipt(p_event,p_user,p_key);
END $$;

REVOKE ALL ON FUNCTION budograph_private.portal_derived_writer_guard(),budograph_private.portal_derived_config_guard(),budograph_private.portal_participation_consistency(),
 budograph_private.portal_participation_snapshot(UUID,TEXT),budograph_private.portal_cutover_receipt(UUID,TEXT,UUID),budograph_private.portal_cutover(UUID,TEXT,UUID,TEXT,TEXT,JSONB,BOOLEAN,BOOLEAN)
 FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION budograph_private.portal_participation_snapshot(UUID,TEXT),budograph_private.portal_cutover_receipt(UUID,TEXT,UUID),budograph_private.portal_cutover(UUID,TEXT,UUID,TEXT,TEXT,JSONB,BOOLEAN,BOOLEAN)
 TO budograph_runtime;
