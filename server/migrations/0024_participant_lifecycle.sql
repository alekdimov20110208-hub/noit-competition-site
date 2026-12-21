-- SPDX-License-Identifier: GPL-3.0-only
-- NOIT03D.1B, local synthetic backend. No activation/publication or native override.
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$ BEGIN
 IF current_user<>'budograph_migrator' OR session_user<>'postgres' OR current_database()<>'postgres' THEN
  RAISE EXCEPTION 'Verified isolated migrator identity required.';
 END IF;
END $$;

CREATE TABLE public.portal_native_evaluation (
 event_id UUID NOT NULL REFERENCES public.portal_event_state(event_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 id UUID NOT NULL, program_revision INTEGER NOT NULL CHECK(program_revision BETWEEN 1 AND 2147483646),
 attendance_epoch INTEGER NOT NULL CHECK(attendance_epoch BETWEEN 0 AND 2147483646),
 event_version INTEGER NOT NULL CHECK(event_version BETWEEN 1 AND 2147483646),
 contract_id UUID NOT NULL,
 source_digest TEXT NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
 native_digest TEXT NOT NULL CHECK(native_digest ~ '^[a-f0-9]{64}$'),
 sql_basis_digest TEXT NOT NULL CHECK(sql_basis_digest ~ '^[a-f0-9]{64}$'),
 outcome TEXT NOT NULL CHECK(outcome IN ('VALID','CONFLICTED')),
 blockers JSONB NOT NULL CHECK(jsonb_typeof(blockers)='array' AND octet_length(blockers::text)<=32768),
 basis TEXT NOT NULL CHECK(basis IN ('GUARDED_V6_CUTOVER','NATIVE_1B')),
 evaluated_by_member_id UUID NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 PRIMARY KEY(event_id,id),
 FOREIGN KEY(event_id,contract_id) REFERENCES public.portal_registration_contract(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(event_id,evaluated_by_member_id) REFERENCES public.event_member(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK((outcome='VALID' AND blockers='[]'::jsonb) OR (outcome='CONFLICTED' AND jsonb_array_length(blockers)>0))
);
CREATE TABLE public.portal_native_gate (
 event_id UUID PRIMARY KEY REFERENCES public.portal_event_state(event_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483646),
 state TEXT NOT NULL CHECK(state IN ('VALID','CONFLICTED','STALE')),
 program_revision INTEGER NOT NULL CHECK(program_revision BETWEEN 1 AND 2147483646),
 attendance_epoch INTEGER NOT NULL CHECK(attendance_epoch BETWEEN 0 AND 2147483646),
 event_version INTEGER NOT NULL CHECK(event_version BETWEEN 1 AND 2147483646),
 contract_id UUID NOT NULL,
 evaluation_id UUID NOT NULL, last_conflict_id UUID,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(updated_at)),
 FOREIGN KEY(event_id,evaluation_id) REFERENCES public.portal_native_evaluation(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(event_id,last_conflict_id) REFERENCES public.portal_native_evaluation(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(event_id,contract_id) REFERENCES public.portal_registration_contract(event_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK(state='VALID' OR last_conflict_id IS NOT NULL)
);
-- Not a GUC or caller-mintable ticket. Only synchronous narrow definers write
-- this private exact-document/audit context, and delete it before returning.
CREATE TABLE budograph_private.portal_lifecycle_write (
 backend_pid INTEGER NOT NULL, transaction_id BIGINT NOT NULL, event_id UUID NOT NULL,
 actor_member_id UUID NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('ROSTER','RESOURCE','DECISION')),
 old_program_revision INTEGER NOT NULL, new_document JSONB,
 decision_id UUID NOT NULL, decision_action TEXT NOT NULL, decision_evidence JSONB NOT NULL,
 PRIMARY KEY(backend_pid,transaction_id,event_id)
);
DO $$ DECLARE v_table TEXT;BEGIN
 FOREACH v_table IN ARRAY ARRAY['portal_native_evaluation','portal_native_gate'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',v_table);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,budograph_runtime,anon,authenticated,service_role',v_table);
  EXECUTE format('CREATE TRIGGER portal_event_lock BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.portal_intake_lock_event()',v_table);
 END LOOP;
END $$;
ALTER TABLE budograph_private.portal_lifecycle_write ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budograph_private.portal_lifecycle_write FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;
CREATE TRIGGER portal_evaluation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.portal_native_evaluation
 FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation();

CREATE FUNCTION budograph_private.portal_native_basis_digest(p_event UUID) RETURNS TEXT
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_object('event',to_jsonb(e),'program',p.document,'programRevision',p.revision,
  'attendanceEpoch',s.attendance_epoch,'contractId',s.registration_contract_id,
  'people',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.portal_person x WHERE x.event_id=p_event),
  'tasks',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM public.task x WHERE x.event_id=p_event AND x.deleted_at IS NULL),
  'links',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.session_id,x.task_id),'[]'::jsonb) FROM public.seminar_task_link x WHERE x.event_id=p_event))::text,'UTF8')),'hex')
 FROM public.event e JOIN public.seminar_program p ON p.event_id=e.id JOIN public.portal_event_state s ON s.event_id=e.id WHERE e.id=p_event
$$;

CREATE OR REPLACE FUNCTION budograph_private.portal_derived_writer_guard() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_event UUID;v_previous UUID;v_ctx budograph_private.portal_lifecycle_write;
BEGIN
 IF TG_TABLE_NAME='event' THEN
  IF TG_OP='DELETE' THEN v_event:=OLD.id;ELSE v_event:=NEW.id;END IF;
  IF TG_OP='UPDATE' THEN v_previous:=OLD.id;END IF;
 ELSE
  IF TG_OP='DELETE' THEN v_event:=OLD.event_id;ELSE v_event:=NEW.event_id;END IF;
  IF TG_OP='UPDATE' THEN v_previous:=OLD.event_id;END IF;
 END IF;
 PERFORM id FROM public.event WHERE id IN (v_event,v_previous) ORDER BY id FOR SHARE;
 IF EXISTS(SELECT 1 FROM public.portal_event_state WHERE event_id IN (v_event,v_previous) AND attendance_mode='DERIVED') THEN
  SELECT * INTO v_ctx FROM budograph_private.portal_lifecycle_write WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current() AND event_id=v_event;
  IF TG_TABLE_NAME='seminar_program' THEN
   IF TG_OP='UPDATE' THEN
    IF v_previous=v_event AND v_ctx.kind IN ('ROSTER','RESOURCE') AND OLD.revision=v_ctx.old_program_revision
     AND NEW.revision=OLD.revision+1 AND NEW.document IS NOT DISTINCT FROM v_ctx.new_document THEN RETURN NEW;END IF;
   END IF;
  ELSIF TG_TABLE_NAME='seminar_decision' THEN
   IF TG_OP='INSERT' THEN
    IF v_ctx.event_id=v_event AND NEW.id=v_ctx.decision_id AND NEW.actor_member_id=v_ctx.actor_member_id AND NEW.response_id IS NULL
     AND NEW.action=v_ctx.decision_action AND NEW.evidence IS NOT DISTINCT FROM v_ctx.decision_evidence THEN RETURN NEW;END IF;
   END IF;
  END IF;
  PERFORM budograph_private.portal_fail('DERIVED_WRITER_BLOCKED',409);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;ELSE RETURN NEW;END IF;
END $$;
CREATE OR REPLACE FUNCTION budograph_private.portal_derived_config_guard() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ctx budograph_private.portal_lifecycle_write;v_allowed TEXT[];
BEGIN
 IF OLD.attendance_mode='DERIVED' THEN
  IF TG_OP='DELETE' THEN PERFORM budograph_private.portal_fail('DERIVED_WRITER_BLOCKED',409);END IF;
  SELECT * INTO v_ctx FROM budograph_private.portal_lifecycle_write WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current() AND event_id=OLD.event_id;
  v_allowed:=ARRAY['availability','config_version','request_epoch','public_entry_enabled'];
  IF v_ctx.kind='ROSTER' THEN
   IF NEW.source_program_revision IS DISTINCT FROM v_ctx.old_program_revision+1 OR NEW.attendance_epoch IS DISTINCT FROM OLD.attendance_epoch+1
    OR NEW.config_version IS DISTINCT FROM OLD.config_version OR NEW.request_epoch IS DISTINCT FROM OLD.request_epoch+1 THEN
    PERFORM budograph_private.portal_fail('PARTICIPATION_INCONSISTENT',409);END IF;
   v_allowed:=v_allowed||ARRAY['source_program_revision','attendance_epoch'];
  ELSIF v_ctx.kind='RESOURCE' THEN
   IF NEW.source_program_revision IS DISTINCT FROM v_ctx.old_program_revision+1 OR NEW.attendance_epoch IS DISTINCT FROM OLD.attendance_epoch
    OR NEW.config_version IS DISTINCT FROM OLD.config_version OR NEW.request_epoch IS DISTINCT FROM OLD.request_epoch THEN
    PERFORM budograph_private.portal_fail('PARTICIPATION_INCONSISTENT',409);END IF;
   v_allowed:=v_allowed||ARRAY['source_program_revision'];
  END IF;
  IF NEW.attendance_mode<>'DERIVED' OR (to_jsonb(NEW)-v_allowed) IS DISTINCT FROM (to_jsonb(OLD)-v_allowed) THEN
   PERFORM budograph_private.portal_fail('DERIVED_WRITER_BLOCKED',409);END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;ELSE RETURN NEW;END IF;
END $$;

CREATE FUNCTION budograph_private.portal_native_gate_consistency() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_event UUID;v_s public.portal_event_state;v_g public.portal_native_gate;v_e public.portal_native_evaluation;v_pr INTEGER;v_ev INTEGER;
BEGIN
 IF TG_OP='DELETE' THEN v_event:=OLD.event_id;ELSE v_event:=NEW.event_id;END IF;
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=v_event;
 IF v_s.event_id IS NULL OR v_s.attendance_mode<>'DERIVED' THEN RETURN NULL;END IF;
 SELECT * INTO v_g FROM public.portal_native_gate WHERE event_id=v_event;
 SELECT revision INTO v_pr FROM public.seminar_program WHERE event_id=v_event;
 SELECT version INTO v_ev FROM public.event WHERE id=v_event;
 IF v_g.event_id IS NULL OR v_g.program_revision IS DISTINCT FROM v_pr OR v_s.source_program_revision IS DISTINCT FROM v_pr
  OR v_g.event_version IS DISTINCT FROM v_ev OR v_g.event_version IS DISTINCT FROM v_s.source_event_version
  OR v_g.attendance_epoch IS DISTINCT FROM v_s.attendance_epoch OR v_g.contract_id IS DISTINCT FROM v_s.registration_contract_id THEN
  PERFORM budograph_private.portal_fail('NATIVE_GATE_INCONSISTENT',409);END IF;
 SELECT * INTO v_e FROM public.portal_native_evaluation WHERE event_id=v_event AND id=v_g.evaluation_id;
 IF v_e.event_id IS NULL THEN PERFORM budograph_private.portal_fail('NATIVE_GATE_INCONSISTENT',409);END IF;
 IF v_g.state IN ('VALID','CONFLICTED') AND (v_e.outcome<>v_g.state OR v_e.program_revision<>v_pr OR v_e.event_version<>v_ev
  OR v_e.attendance_epoch<>v_s.attendance_epoch OR v_e.contract_id<>v_s.registration_contract_id
  OR v_e.sql_basis_digest IS DISTINCT FROM budograph_private.portal_native_basis_digest(v_event)) THEN
  PERFORM budograph_private.portal_fail('NATIVE_GATE_INCONSISTENT',409);END IF;
 IF v_g.state<>'VALID' AND NOT EXISTS(SELECT 1 FROM public.portal_native_evaluation WHERE event_id=v_event AND id=v_g.last_conflict_id AND outcome='CONFLICTED') THEN
  PERFORM budograph_private.portal_fail('NATIVE_GATE_INCONSISTENT',409);END IF;
 RETURN NULL;
END $$;

ALTER TABLE public.portal_control_command DROP CONSTRAINT portal_control_kind_v6,DROP CONSTRAINT portal_control_actor_v6;
ALTER TABLE public.portal_control_command
 ADD CONSTRAINT portal_control_kind_v7 CHECK(operation_kind IN ('CONFIGURE','AVAILABILITY','REFRESH','LOGOUT','REVOKE_ACCESS','REVIEW_BATCH','CUTOVER','LIFECYCLE')),
 ADD CONSTRAINT portal_control_actor_v7 CHECK(
 (actor_kind='ORGANIZER' AND actor_member_id IS NOT NULL AND actor_session_id IS NULL AND actor_session_kind IS NULL AND operation_kind IN ('CONFIGURE','AVAILABILITY','REVOKE_ACCESS','REVIEW_BATCH','CUTOVER','LIFECYCLE'))
 OR (actor_kind='SESSION' AND actor_member_id IS NULL AND actor_session_id IS NOT NULL AND actor_session_kind IS NOT DISTINCT FROM 'SESSION' AND operation_kind IN ('REFRESH','LOGOUT'))),
 ADD CONSTRAINT portal_lifecycle_typed_effect CHECK(operation_kind<>'LIFECYCLE' OR (effect?'action' AND jsonb_typeof(effect->'action')='string' AND effect->>'action' IN ('CONFIRM','REJECT','DUPLICATE','REMOVE','RESOURCE_EDIT','RESOURCE_RECHECK')));
ALTER TABLE public.portal_command DROP CONSTRAINT portal_command_kind_v5,DROP CONSTRAINT portal_command_actor_v5;
ALTER TABLE public.portal_command
 ADD CONSTRAINT portal_command_kind_v7 CHECK(operation_kind IN ('INITIAL','CORRECTION','WITHDRAWAL','REJECT','PREPARE','CONFIRM','DUPLICATE','REMOVE')),
 ADD CONSTRAINT portal_command_actor_v7 CHECK(
 (actor_kind='REQUEST' AND actor_request_id IS NOT NULL AND actor_member_id IS NULL AND operation_kind IN ('INITIAL','CORRECTION','WITHDRAWAL') AND actor_request_id=effect_request_id AND batch_id IS NULL AND reviewed_selection IS NULL)
 OR (actor_kind='ORGANIZER' AND actor_request_id IS NULL AND actor_member_id IS NOT NULL AND operation_kind IN ('REJECT','PREPARE','CONFIRM','DUPLICATE','REMOVE')));

CREATE FUNCTION budograph_private.portal_lifecycle_receipt(p_event UUID,p_user TEXT,p_key UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_mid UUID;v_c public.portal_control_command;
BEGIN
 PERFORM budograph_private.portal_event_lock(p_event);v_mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT * INTO v_c FROM public.portal_control_command WHERE event_id=p_event AND actor_member_id=v_mid AND operation_kind='LIFECYCLE' AND operation_key=p_key;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','UNKNOWN');END IF;
 RETURN jsonb_build_object('outcome','COMMITTED','operationKey',p_key,'intentFingerprint',v_c.fingerprint,'effect',v_c.effect);
END $$;
CREATE FUNCTION budograph_private.portal_lifecycle_duplicate_hint(p_event UUID,p_request UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.portal_registration r
  JOIN public.portal_registration_revision v ON v.event_id=r.event_id AND v.request_id=r.id AND v.revision=r.latest_revision
  JOIN public.portal_registration q ON q.event_id=r.event_id AND q.id<>r.id
  JOIN public.portal_registration_revision z ON z.event_id=q.event_id AND z.request_id=q.id
   AND z.revision=coalesce((SELECT p.accepted_revision FROM public.portal_person p WHERE p.event_id=q.event_id AND p.primary_request_id=q.id AND p.status='ACTIVE'),q.latest_revision)
  WHERE r.event_id=p_event AND r.id=p_request AND r.canonical_person_id IS NULL AND v.kind='INITIAL'
   AND (q.canonical_person_id IS NULL OR EXISTS(SELECT 1 FROM public.portal_person p WHERE p.event_id=q.event_id AND p.primary_request_id=q.id AND p.status='ACTIVE'))
   AND ((lower(regexp_replace(z.declaration->>'displayName','[[:space:]]+',' ','g'))=lower(regexp_replace(v.declaration->>'displayName','[[:space:]]+',' ','g')) AND z.declaration->>'clubId'=v.declaration->>'clubId')
    OR (nullif(v.declaration->>'contactEmail','') IS NOT NULL AND lower(z.declaration->>'contactEmail')=lower(v.declaration->>'contactEmail'))))
$$;

CREATE OR REPLACE FUNCTION budograph_private.portal_participation_consistency() RETURNS TRIGGER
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
   WHERE p.event_id=ev AND p.status='ACTIVE' AND (r.canonical_person_id IS DISTINCT FROM p.id OR r.last_decision NOT IN ('ACCEPTED','DUPLICATE','REJECTED')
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

CREATE FUNCTION budograph_private.portal_lifecycle_snapshot(p_event UUID,p_user TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE e public.event;mid UUID;s public.portal_event_state;doc JSONB;pr INTEGER;roots JSONB;persons JSONB;tasks JSONB;links JSONB;
 config JSONB;facts JSONB;requests JSONB;admissions JSONB;payload JSONB;v_gate JSONB;
BEGIN
 e:=budograph_private.portal_event_lock(p_event);mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT document,revision INTO doc,pr FROM public.seminar_program WHERE event_id=p_event FOR UPDATE;
 SELECT * INTO s FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 IF s.event_id IS NULL OR pr IS NULL THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404);END IF;
 PERFORM id FROM public.portal_registration WHERE event_id=p_event ORDER BY id FOR UPDATE;
 PERFORM id FROM public.portal_person WHERE event_id=p_event ORDER BY id FOR UPDATE;
 IF s.attendance_mode<>'DERIVED' OR s.source_program_revision IS DISTINCT FROM pr OR s.source_event_version IS DISTINCT FROM e.version THEN PERFORM budograph_private.portal_fail('RECONCILIATION_REQUIRED',409);END IF;
 SELECT to_jsonb(g) INTO v_gate FROM public.portal_native_gate g WHERE event_id=p_event FOR UPDATE;
 IF v_gate IS NULL THEN PERFORM budograph_private.portal_fail('NATIVE_GATE_INCONSISTENT',409);END IF;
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
  'suspectedDuplicate',budograph_private.portal_lifecycle_duplicate_hint(p_event,r.id),
  'review',r.prepared_review,'revisions',(SELECT coalesce(jsonb_agg(jsonb_build_object('revision',v.revision,'kind',v.kind,'declaration',v.declaration,
   'baseParticipationVersion',v.base_participation_version,'createdAt',to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'configVersionSeen',v.config_version_seen) ORDER BY v.revision),'[]'::jsonb)
   FROM public.portal_registration_revision v WHERE v.event_id=p_event AND v.request_id=r.id)) ORDER BY r.id),'[]'::jsonb)
  INTO requests FROM public.portal_registration r WHERE r.event_id=p_event;
 SELECT coalesce(jsonb_agg(jsonb_build_object('requestId',v.request_id,'revision',v.revision,'contractId',a.contract_id,'currentContractId',s.registration_contract_id,
  'admittedConfig',c.config||jsonb_build_object('eventId',p_event,'version',a.admitted_notice_version,'availability','OPEN','attendanceMode','MANUAL')) ORDER BY v.request_id,v.revision),'[]'::jsonb)
  INTO admissions FROM public.portal_registration_revision v JOIN public.portal_revision_admission a ON a.event_id=v.event_id AND a.request_id=v.request_id AND a.revision=v.revision
  JOIN public.portal_registration_contract c ON c.event_id=a.event_id AND c.id=a.contract_id
  WHERE v.event_id=p_event AND v.kind<>'WITHDRAWAL' AND a.admitted_notice_version=v.notice_version;
 payload:=jsonb_build_object('event',to_jsonb(e),'program',doc,'programRevision',pr,'state',to_jsonb(s),'roots',roots,'people',persons,'tasks',tasks,'links',links,
  'requests',requests,'admissions',admissions,'nativeGate',v_gate);
 IF octet_length(payload::text)>67108864 THEN PERFORM budograph_private.portal_fail('ROSTER_LIMIT',409);END IF;
 RETURN jsonb_build_object('digest',encode(sha256(convert_to(payload::text,'UTF8')),'hex'),'memberId',mid,
  'now',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'event',to_jsonb(e),'program',doc,'programRevision',pr,'tasks',tasks,'links',links,'nativeGate',v_gate,
  'nativeEvaluation',(SELECT to_jsonb(ne) FROM public.portal_native_evaluation ne WHERE ne.event_id=p_event AND ne.id=(v_gate->>'evaluation_id')::uuid),
  'lastConflict',(SELECT to_jsonb(ne) FROM public.portal_native_evaluation ne WHERE ne.event_id=p_event AND ne.id=(v_gate->>'last_conflict_id')::uuid),
  'rootMeta',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'privacyExpiresAt',r.privacy_expires_at,'accessExpired',r.privacy_expires_at IS NULL OR r.privacy_expires_at<=clock_timestamp()) ORDER BY r.id),'[]'::jsonb) FROM public.portal_registration r WHERE r.event_id=p_event),
  'portal',jsonb_build_object('completeness','COMPLETE','config',config,'requests',requests,'people',persons,'program',facts,
   -- The digest above retains the full collection, including rejected roots.
   -- Candidate evidence must belong to the exact returned READY request slice.
   'admissionContracts',(SELECT coalesce(jsonb_agg(a ORDER BY a->>'requestId',(a->>'revision')::integer),'[]'::jsonb)
    FROM jsonb_array_elements(admissions) a WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(requests) candidate_request WHERE candidate_request->>'id'=a->>'requestId')),
   'source',jsonb_build_object('eventId',p_event,'eventVersion',e.version,'configVersion',s.config_version,'requestEpoch',s.request_epoch,'attendanceEpoch',s.attendance_epoch,
    'programRevision',pr,'completeCollectionDigest',encode(sha256(convert_to(payload::text,'UTF8')),'hex'))));
END $$;


CREATE FUNCTION budograph_private.portal_lifecycle_declaration(p_event UUID,p_request UUID,p_revision INTEGER) RETURNS JSONB
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE v_s public.portal_event_state;v_r public.portal_registration_revision;v_a public.portal_revision_admission;v_c public.portal_registration_contract;
BEGIN
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=p_event;
 SELECT * INTO v_r FROM public.portal_registration_revision WHERE event_id=p_event AND request_id=p_request AND revision=p_revision;
 SELECT * INTO v_a FROM public.portal_revision_admission WHERE event_id=p_event AND request_id=p_request AND revision=p_revision;
 SELECT * INTO v_c FROM public.portal_registration_contract WHERE event_id=p_event AND id=v_a.contract_id;
 IF v_r.request_id IS NULL OR v_r.kind NOT IN ('INITIAL','CORRECTION') OR v_r.declaration IS NULL
  OR v_a.contract_id IS DISTINCT FROM v_s.registration_contract_id OR v_c.id IS NULL
  OR v_a.admitted_notice_version IS DISTINCT FROM v_r.notice_version OR v_r.notice_version IS DISTINCT FROM v_r.config_version_seen
  OR v_r.declaration->'noticeVersion' IS DISTINCT FROM to_jsonb(v_r.notice_version)
  OR v_r.config_version_seen>v_s.config_version
  OR v_c.config->'block' IS DISTINCT FROM jsonb_build_object('id',v_s.block_id,'startAt',to_char(v_s.block_start_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'endAt',to_char(v_s.block_end_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'label',v_s.block_label)
  OR v_c.config->'allowedGroupIds' IS DISTINCT FROM to_jsonb(v_s.allowed_group_ids)
  OR v_c.config->'fieldPolicy' IS DISTINCT FROM v_s.field_policy
  OR v_c.config->'disciplineKey' IS DISTINCT FROM coalesce(to_jsonb(v_s.discipline_key),'null'::jsonb)
  OR v_r.declaration->>'blockId' IS DISTINCT FROM v_s.block_id::text THEN
  PERFORM budograph_private.portal_fail('CONTRACT_UNPROVEN',409);END IF;
 RETURN v_r.declaration;
END $$;

CREATE FUNCTION budograph_private.portal_lifecycle_record_native(p_event UUID,p_member UUID,p_source TEXT,p_proof JSONB) RETURNS UUID
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_s public.portal_event_state;v_gate public.portal_native_gate;v_pr INTEGER;v_ev INTEGER;v_id UUID:=gen_random_uuid();
BEGIN
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=p_event;
 SELECT revision INTO v_pr FROM public.seminar_program WHERE event_id=p_event;
 SELECT version INTO v_ev FROM public.event WHERE id=p_event;
 SELECT * INTO v_gate FROM public.portal_native_gate WHERE event_id=p_event;
 IF p_proof IS NULL OR jsonb_typeof(p_proof)<>'object' OR NOT(p_proof?&ARRAY['sourceDigest','programRevision','attendanceEpoch','eventVersion','contractId','nativeDigest','outcome','blockers'])
  OR p_proof-ARRAY['sourceDigest','programRevision','attendanceEpoch','eventVersion','contractId','nativeDigest','outcome','blockers']<>'{}'::jsonb
  OR p_proof->>'sourceDigest' IS DISTINCT FROM p_source OR p_source IS NULL OR p_source !~ '^[a-f0-9]{64}$'
  OR p_proof->'programRevision' IS DISTINCT FROM to_jsonb(v_pr) OR p_proof->'attendanceEpoch' IS DISTINCT FROM to_jsonb(v_s.attendance_epoch)
  OR p_proof->'eventVersion' IS DISTINCT FROM to_jsonb(v_ev) OR p_proof->>'contractId' IS DISTINCT FROM v_s.registration_contract_id::text
  OR p_proof->>'nativeDigest' IS NULL OR p_proof->>'nativeDigest' !~ '^[a-f0-9]{64}$'
  OR p_proof->>'outcome' IS NULL OR p_proof->>'outcome' NOT IN ('VALID','CONFLICTED')
  OR jsonb_typeof(p_proof->'blockers') IS DISTINCT FROM 'array' OR octet_length((p_proof->'blockers')::text)>32768 THEN
  PERFORM budograph_private.portal_fail('NATIVE_INPUT_UNAVAILABLE',409);END IF;
 IF (p_proof->>'outcome'='VALID' AND p_proof->'blockers'<>'[]'::jsonb)
  OR (p_proof->>'outcome'='CONFLICTED' AND (jsonb_array_length(p_proof->'blockers')=0 OR EXISTS(
   SELECT 1 FROM jsonb_array_elements(p_proof->'blockers') f WHERE jsonb_typeof(f)<>'object' OR f->>'status' IS DISTINCT FROM 'conflict'
    OR f->>'rule' IS NULL OR f->>'rule' NOT IN ('R03','R04','R05','R06','R07','R08','R09')
    OR f->>'code' IS NULL OR f->>'code' !~ '^[A-Z_]{1,80}$'
    OR f-ARRAY['rule','code','status','sessionIds','entityIds','poolId','interval','deficit','actual','required','totalDemand','availableSupply']<>'{}'::jsonb))) THEN
  PERFORM budograph_private.portal_fail('NATIVE_INPUT_UNAVAILABLE',409);END IF;
 IF v_gate.version>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);END IF;
 INSERT INTO public.portal_native_evaluation(event_id,id,program_revision,attendance_epoch,event_version,contract_id,source_digest,native_digest,sql_basis_digest,outcome,blockers,basis,evaluated_by_member_id)
 VALUES(p_event,v_id,v_pr,v_s.attendance_epoch,v_ev,v_s.registration_contract_id,p_source,p_proof->>'nativeDigest',budograph_private.portal_native_basis_digest(p_event),p_proof->>'outcome',p_proof->'blockers','NATIVE_1B',p_member);
 INSERT INTO public.portal_native_gate(event_id,version,state,program_revision,attendance_epoch,event_version,contract_id,evaluation_id,last_conflict_id)
 VALUES(p_event,coalesce(v_gate.version,0)+1,p_proof->>'outcome',v_pr,v_s.attendance_epoch,v_ev,v_s.registration_contract_id,v_id,
  CASE WHEN p_proof->>'outcome'='CONFLICTED' THEN v_id ELSE v_gate.last_conflict_id END)
 ON CONFLICT(event_id) DO UPDATE SET version=EXCLUDED.version,state=EXCLUDED.state,program_revision=EXCLUDED.program_revision,
  attendance_epoch=EXCLUDED.attendance_epoch,event_version=EXCLUDED.event_version,contract_id=EXCLUDED.contract_id,
  evaluation_id=EXCLUDED.evaluation_id,last_conflict_id=EXCLUDED.last_conflict_id,updated_at=clock_timestamp();
 RETURN v_id;
END $$;

CREATE FUNCTION budograph_private.portal_lifecycle_commit(p_event UUID,p_user TEXT,p_key UUID,p_fingerprint TEXT,p_source TEXT,p_choice JSONB,p_counts JSONB,p_native JSONB,p_conflict_approved BOOLEAN) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE v_prior JSONB;v_snapshot JSONB;v_mid UUID;v_s public.portal_event_state;v_gate public.portal_native_gate;
 v_r public.portal_registration;v_person public.portal_person;v_revision public.portal_registration_revision;v_target public.portal_person;
 v_action TEXT;v_rid UUID;v_group UUID;v_decl JSONB;v_new_person UUID;v_reason TEXT;v_doc JSONB;v_new_doc JSONB;v_counts JSONB;
 v_pr INTEGER;v_reviewed INTEGER;v_attendance BOOLEAN;v_eval UUID;v_active INTEGER;v_edges INTEGER;
 v_command UUID:=gen_random_uuid();v_decision UUID:=gen_random_uuid();v_evidence JSONB;v_effect JSONB;v_stamp TIMESTAMPTZ:=clock_timestamp();
BEGIN
 v_prior:=budograph_private.portal_lifecycle_receipt(p_event,p_user,p_key);
 IF v_prior->>'outcome'='COMMITTED' THEN
  IF v_prior->>'intentFingerprint' IS DISTINCT FROM p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409);END IF;
  RETURN v_prior;
 END IF;
 IF p_key IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_source IS NULL OR p_source !~ '^[a-f0-9]{64}$'
  OR p_choice IS NULL OR jsonb_typeof(p_choice)<>'object' OR NOT(p_choice?&ARRAY['action','requestId','requestVersion','personVersion','reviewedRevision','groupId','personId','targetRequestId','distinctPersonAcknowledged','reason'])
  OR p_choice-ARRAY['action','requestId','requestVersion','personVersion','reviewedRevision','groupId','personId','targetRequestId','distinctPersonAcknowledged','reason']<>'{}'::jsonb THEN
  PERFORM budograph_private.portal_fail('INVALID_INPUT',400);END IF;
 v_snapshot:=budograph_private.portal_lifecycle_snapshot(p_event,p_user);
 IF v_snapshot->>'digest' IS DISTINCT FROM p_source THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409);END IF;
 v_mid:=(v_snapshot->>'memberId')::uuid;v_pr:=(v_snapshot->>'programRevision')::integer;v_doc:=v_snapshot->'program';
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=p_event;
 SELECT * INTO v_gate FROM public.portal_native_gate WHERE event_id=p_event;
 v_action:=p_choice->>'action';v_rid:=(p_choice->>'requestId')::uuid;v_reviewed:=(p_choice->>'reviewedRevision')::integer;
 IF v_action IS NULL OR v_action NOT IN ('CONFIRM','REJECT','DUPLICATE','REMOVE') THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400);END IF;
 SELECT * INTO v_r FROM public.portal_registration WHERE event_id=p_event AND id=v_rid;
 IF v_r.id IS NULL OR v_r.version IS DISTINCT FROM (p_choice->>'requestVersion')::integer THEN PERFORM budograph_private.portal_fail('STALE_REQUEST',409);END IF;
 SELECT * INTO v_person FROM public.portal_person WHERE event_id=p_event AND id=v_r.canonical_person_id;
 IF v_person.id IS NOT NULL AND (v_person.primary_request_id<>v_r.id OR v_person.status<>'ACTIVE') THEN
  PERFORM budograph_private.portal_fail('KNOWN_DUPLICATE',409);END IF;
 IF v_action<>'REMOVE' AND (v_r.privacy_expires_at IS NULL OR v_r.privacy_expires_at<=clock_timestamp() OR budograph_private.portal_event_deadline(p_event)<=clock_timestamp()) THEN
  PERFORM budograph_private.portal_fail('ACCESS_EXPIRED',409);END IF;
 IF v_action='DUPLICATE' THEN
  SELECT * INTO v_target FROM public.portal_person WHERE event_id=p_event AND primary_request_id=(p_choice->>'targetRequestId')::uuid AND status='ACTIVE';
  IF v_target.id IS NULL OR v_person.id IS NOT NULL OR v_r.canonical_person_id IS NOT NULL THEN PERFORM budograph_private.portal_fail('INVALID_TRANSITION',409);END IF;
  IF v_target.version IS DISTINCT FROM (p_choice->>'personVersion')::integer THEN PERFORM budograph_private.portal_fail('STALE_PERSON',409);END IF;
 ELSIF v_person.version IS DISTINCT FROM (p_choice->>'personVersion')::integer THEN PERFORM budograph_private.portal_fail('STALE_PERSON',409);END IF;
 IF v_action='REMOVE' THEN
  IF v_person.id IS NULL OR v_reviewed IS DISTINCT FROM coalesce(v_r.pending_revision,v_person.accepted_revision) THEN PERFORM budograph_private.portal_fail('STALE_REVIEW',409);END IF;
 ELSE
  IF v_r.pending_revision IS NULL OR v_reviewed IS DISTINCT FROM v_r.pending_revision OR v_r.workflow<>'PENDING' THEN PERFORM budograph_private.portal_fail('STALE_REVIEW',409);END IF;
 END IF;
 SELECT * INTO v_revision FROM public.portal_registration_revision WHERE event_id=p_event AND request_id=v_rid AND revision=v_reviewed;
 IF v_revision.request_id IS NULL THEN PERFORM budograph_private.portal_fail('INVALID_TRANSITION',409);END IF;
 v_attendance:=v_action IN ('CONFIRM','REMOVE');
 IF v_r.version>=2147483646 OR v_s.request_epoch>=2147483646 OR (v_attendance AND (v_s.attendance_epoch>=2147483646 OR v_pr>=2147483646))
  OR (v_person.id IS NOT NULL AND v_person.version>=2147483646) THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);END IF;
 IF v_action='CONFIRM' THEN
  IF v_gate.state<>'VALID' OR v_gate.program_revision<>v_pr OR v_gate.attendance_epoch<>v_s.attendance_epoch
   OR NOT EXISTS(SELECT 1 FROM public.portal_native_evaluation ne WHERE ne.event_id=p_event AND ne.id=v_gate.evaluation_id AND ne.outcome='VALID' AND ne.sql_basis_digest=budograph_private.portal_native_basis_digest(p_event)) THEN
   PERFORM budograph_private.portal_fail('NATIVE_REVALIDATION_REQUIRED',409);END IF;
  IF p_native->>'outcome' IS DISTINCT FROM 'VALID' THEN PERFORM budograph_private.portal_fail('NATIVE_CONFLICT',409);END IF;
  v_decl:=budograph_private.portal_lifecycle_declaration(p_event,v_rid,v_reviewed);v_group:=(p_choice->>'groupId')::uuid;
  IF NOT coalesce(v_group=ANY(v_s.allowed_group_ids),FALSE) OR NOT EXISTS(
   SELECT 1 FROM jsonb_array_elements(v_doc->'groups') g JOIN jsonb_array_elements(v_doc->'clubs') c ON c.value->>'id'=g.value->>'clubId'
   WHERE g.value->>'id'=v_group::text AND g.value->>'clubId'=v_decl->>'clubId' AND g.value->'compositionConfirmed'='true'::jsonb AND c.value->>'confirmation'='confirmed') THEN
   PERFORM budograph_private.portal_fail('INCOMPATIBLE_GROUP',409);END IF;
  IF v_person.id IS NULL THEN
   IF v_revision.kind<>'INITIAL' OR (SELECT count(*) FROM public.portal_person WHERE event_id=p_event AND status='ACTIVE')>=60 THEN PERFORM budograph_private.portal_fail('ROSTER_LIMIT',409);END IF;
   IF budograph_private.portal_lifecycle_duplicate_hint(p_event,v_rid) AND p_choice->'distinctPersonAcknowledged' IS DISTINCT FROM 'true'::jsonb THEN PERFORM budograph_private.portal_fail('DUPLICATE_REVIEW_REQUIRED',409);END IF;
   v_new_person:=(p_choice->>'personId')::uuid;
   IF v_new_person IS NULL OR EXISTS(SELECT 1 FROM public.portal_person WHERE event_id=p_event AND id=v_new_person) THEN PERFORM budograph_private.portal_fail('KNOWN_DUPLICATE',409);END IF;
   INSERT INTO public.portal_person(event_id,id,version,status,primary_request_id,accepted_request_id,accepted_revision,group_id,club_id,block_id,access_epoch,confirmed_by_member_id,confirmed_at)
   VALUES(p_event,v_new_person,1,'ACTIVE',v_rid,v_rid,v_reviewed,v_group,(v_decl->>'clubId')::uuid,(v_decl->>'blockId')::uuid,1,v_mid,v_stamp);
  ELSE
   IF v_revision.kind<>'CORRECTION' OR v_revision.base_participation_version IS DISTINCT FROM v_person.version OR (p_choice->>'personId')::uuid IS DISTINCT FROM v_person.id THEN PERFORM budograph_private.portal_fail('STALE_PERSON',409);END IF;
   v_new_person:=v_person.id;
   UPDATE public.portal_person SET version=version+1,accepted_revision=v_reviewed,group_id=v_group,club_id=(v_decl->>'clubId')::uuid,block_id=(v_decl->>'blockId')::uuid,
    confirmed_by_member_id=v_mid,confirmed_at=v_stamp WHERE event_id=p_event AND id=v_new_person;
  END IF;
  UPDATE public.portal_registration SET canonical_person_id=v_new_person,version=version+1,workflow='CLOSED',pending_revision=NULL,prepared_review=NULL,last_decision='ACCEPTED' WHERE event_id=p_event AND id=v_rid;
 ELSIF v_action='REJECT' THEN
  IF v_revision.kind='WITHDRAWAL' THEN PERFORM budograph_private.portal_fail('WITHDRAWAL_REMOVAL_REQUIRED',409);END IF;
  UPDATE public.portal_registration SET version=version+1,workflow='CLOSED',pending_revision=NULL,prepared_review=NULL,last_decision='REJECTED' WHERE event_id=p_event AND id=v_rid;
 ELSIF v_action='DUPLICATE' THEN
  IF v_revision.kind<>'INITIAL' THEN PERFORM budograph_private.portal_fail('INVALID_TRANSITION',409);END IF;
  UPDATE public.portal_registration SET canonical_person_id=v_target.id,version=version+1,workflow='CLOSED',pending_revision=NULL,prepared_review=NULL,last_decision='DUPLICATE' WHERE event_id=p_event AND id=v_rid;
 ELSE
  v_reason:=p_choice->>'reason';
  IF v_reason IS NULL OR v_reason NOT IN ('WITHDRAWAL','ORGANIZER_REMOVAL','DUPLICATE_RESOLUTION') OR (v_reason='WITHDRAWAL' AND (v_r.pending_revision IS NULL OR v_revision.kind<>'WITHDRAWAL')) THEN
   PERFORM budograph_private.portal_fail('WITHDRAWAL_REMOVAL_REQUIRED',409);END IF;
  IF p_native->>'outcome' IS NULL OR p_native->>'outcome' NOT IN ('VALID','CONFLICTED') OR (p_native->>'outcome'='CONFLICTED' AND p_conflict_approved IS DISTINCT FROM TRUE) THEN
   PERFORM budograph_private.portal_fail('CONFLICT_APPROVAL_REQUIRED',409);END IF;
  IF v_person.access_epoch>=2147483646 OR EXISTS(SELECT 1 FROM public.portal_access a JOIN public.portal_registration r ON r.event_id=a.event_id AND r.id=a.request_id
   WHERE r.event_id=p_event AND r.canonical_person_id=v_person.id AND a.revoked_at IS NULL AND a.version>=2147483646) THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);END IF;
  UPDATE public.portal_person SET version=version+1,access_epoch=access_epoch+1,status='REMOVED',removed_at=v_stamp,removal_reason=v_reason WHERE event_id=p_event AND id=v_person.id;
  UPDATE public.portal_registration SET version=version+1,workflow='CLOSED',pending_revision=NULL,prepared_review=NULL,last_decision='REMOVED' WHERE event_id=p_event AND id=v_rid;
  UPDATE public.portal_access a SET version=a.version+1,revoked_at=v_stamp WHERE a.event_id=p_event AND a.revoked_at IS NULL
   AND a.request_id IN (SELECT r.id FROM public.portal_registration r WHERE r.event_id=p_event AND r.canonical_person_id=v_person.id);
 END IF;
 SELECT jsonb_agg(jsonb_build_object('groupId',g.value->'id','count',(SELECT count(*)::integer FROM public.portal_person p WHERE p.event_id=p_event AND p.status='ACTIVE' AND p.group_id::text=g.value->>'id')) ORDER BY g.value->>'id')
  INTO v_counts FROM jsonb_array_elements(v_doc->'groups') g;
 IF v_counts IS DISTINCT FROM p_counts THEN PERFORM budograph_private.portal_fail('PARTICIPATION_INCONSISTENT',409);END IF;
 v_new_doc:=v_doc;
 IF v_attendance THEN
  SELECT jsonb_set(v_doc,'{groups}',jsonb_agg(g.value||jsonb_build_object('expectedHeadcount',(SELECT c->'count' FROM jsonb_array_elements(v_counts) c WHERE c->>'groupId'=g.value->>'id')) ORDER BY g.ordinality)) INTO v_new_doc
   FROM jsonb_array_elements(v_doc->'groups') WITH ORDINALITY g(value,ordinality);
 END IF;
 v_evidence:=jsonb_build_object('requestId',v_rid,'revision',v_reviewed,'action',v_action,'sourceDigest',p_source,'programRevision',v_pr+CASE WHEN v_attendance THEN 1 ELSE 0 END);
 INSERT INTO budograph_private.portal_lifecycle_write(backend_pid,transaction_id,event_id,actor_member_id,kind,old_program_revision,new_document,decision_id,decision_action,decision_evidence)
 VALUES(pg_backend_pid(),txid_current(),p_event,v_mid,CASE WHEN v_attendance THEN 'ROSTER' ELSE 'DECISION' END,v_pr,v_new_doc,v_decision,'portal_lifecycle_'||lower(v_action),v_evidence);
 IF v_attendance THEN
  UPDATE public.seminar_program SET document=v_new_doc,revision=revision+1,updated_at=v_stamp WHERE event_id=p_event;
  UPDATE public.portal_event_state SET source_program_revision=v_pr+1,attendance_epoch=attendance_epoch+1,request_epoch=request_epoch+1 WHERE event_id=p_event;
  v_eval:=budograph_private.portal_lifecycle_record_native(p_event,v_mid,p_source,p_native);
 ELSE UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=p_event;
 END IF;
 INSERT INTO public.seminar_decision(id,event_id,actor_member_id,response_id,action,evidence) VALUES(v_decision,p_event,v_mid,NULL,'portal_lifecycle_'||lower(v_action),v_evidence);
 SELECT count(*)::integer INTO v_active FROM public.portal_person WHERE event_id=p_event AND status='ACTIVE';
 SELECT coalesce(sum((c->>'count')::integer),0)::integer INTO v_edges FROM jsonb_array_elements(v_doc->'sessions') ss CROSS JOIN LATERAL jsonb_array_elements(v_counts) c WHERE ss->'groupIds' ? (c->>'groupId');
 v_effect:=jsonb_build_object('action',v_action,'requestId',v_rid,'revision',v_reviewed,'requestVersion',v_r.version+1,'active',v_active,'counts',v_counts,'uniqueEdges',v_edges,
  'programRevision',v_pr+CASE WHEN v_attendance THEN 1 ELSE 0 END,'attendanceEpoch',v_s.attendance_epoch+CASE WHEN v_attendance THEN 1 ELSE 0 END,
  'nativeState',(SELECT state FROM public.portal_native_gate WHERE event_id=p_event),'sourceDigest',p_source);
 INSERT INTO public.portal_control_command(event_id,id,actor_kind,actor_member_id,operation_kind,operation_key,fingerprint,effect,created_at)
 VALUES(p_event,v_command,'ORGANIZER',v_mid,'LIFECYCLE',p_key,p_fingerprint,v_effect,v_stamp);
 INSERT INTO public.portal_command(event_id,id,actor_kind,actor_member_id,operation_kind,operation_key,fingerprint,effect_request_id,effect_revision,created_at,batch_id,resulting_request_version,reviewed_selection)
 VALUES(p_event,gen_random_uuid(),'ORGANIZER',v_mid,v_action,p_key,p_fingerprint,v_rid,v_reviewed,v_stamp,v_command,v_r.version+1,
  jsonb_build_object('groupId',v_group,'reason',v_reason,'distinctPersonAcknowledged',p_choice->'distinctPersonAcknowledged','sourceDigest',p_source));
 DELETE FROM budograph_private.portal_lifecycle_write WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current() AND event_id=p_event;
 RETURN budograph_private.portal_lifecycle_receipt(p_event,p_user,p_key);
END $$;

CREATE FUNCTION budograph_private.portal_resource_restore(p_event UUID,p_user TEXT,p_key UUID,p_fingerprint TEXT,p_source TEXT,p_kind TEXT,p_entity UUID,p_action TEXT,p_expected INTEGER,p_value JSONB,p_native JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE v_prior JSONB;v_snapshot JSONB;v_mid UUID;v_s public.portal_event_state;v_g public.portal_native_gate;v_doc JSONB;v_old JSONB;v_new JSONB;v_pr INTEGER;
 v_index INTEGER;v_eval UUID;v_stamp TIMESTAMPTZ:=clock_timestamp();v_decision UUID:=gen_random_uuid();v_evidence JSONB;v_effect JSONB;v_counts JSONB;v_active INTEGER;v_edges INTEGER;
BEGIN
 v_prior:=budograph_private.portal_lifecycle_receipt(p_event,p_user,p_key);
 IF v_prior->>'outcome'='COMMITTED' THEN
  IF v_prior->>'intentFingerprint' IS DISTINCT FROM p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409);END IF;
  RETURN v_prior;
 END IF;
 IF host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR p_key IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$'
  OR p_source IS NULL OR p_source !~ '^[a-f0-9]{64}$' OR p_kind IS NULL OR p_kind NOT IN ('equipmentPools','sessions')
  OR p_entity IS NULL OR p_action IS NULL OR p_action NOT IN ('RESOURCE_EDIT','RESOURCE_RECHECK') OR p_value IS NULL OR jsonb_typeof(p_value)<>'object' THEN
  PERFORM budograph_private.portal_fail('INVALID_RESOURCE_DELTA',409);END IF;
 v_snapshot:=budograph_private.portal_lifecycle_snapshot(p_event,p_user);
 IF v_snapshot->>'digest' IS DISTINCT FROM p_source OR (v_snapshot->>'programRevision')::integer IS DISTINCT FROM p_expected THEN PERFORM budograph_private.portal_fail('STALE_SOURCE',409);END IF;
 v_mid:=(v_snapshot->>'memberId')::uuid;v_doc:=v_snapshot->'program';v_pr:=(v_snapshot->>'programRevision')::integer;
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=p_event;
 SELECT * INTO v_g FROM public.portal_native_gate WHERE event_id=p_event;
 IF v_g.state NOT IN ('CONFLICTED','STALE') OR v_g.last_conflict_id IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.portal_native_evaluation e WHERE e.event_id=p_event AND e.id=v_g.last_conflict_id AND e.outcome='CONFLICTED') THEN
  PERFORM budograph_private.portal_fail('RESTORATION_NOT_REQUIRED',409);END IF;
 SELECT x.value,(x.ordinality-1)::integer INTO v_old,v_index FROM jsonb_array_elements(v_doc->p_kind) WITH ORDINALITY x(value,ordinality) WHERE x.value->>'id'=p_entity::text;
 IF v_old IS NULL OR p_value->>'id' IS DISTINCT FROM p_entity::text THEN PERFORM budograph_private.portal_fail('INVALID_RESOURCE_DELTA',409);END IF;
 IF p_action='RESOURCE_RECHECK' THEN
  IF p_value IS DISTINCT FROM v_old THEN PERFORM budograph_private.portal_fail('INVALID_RESOURCE_DELTA',409);END IF;
 ELSE
  IF v_pr>=2147483646 OR p_value=v_old THEN PERFORM budograph_private.portal_fail('INVALID_RESOURCE_DELTA',409);END IF;
  IF p_kind='equipmentPools' THEN
   IF (p_value-ARRAY['totalUnits','unavailableUnits']) IS DISTINCT FROM (v_old-ARRAY['totalUnits','unavailableUnits'])
    OR p_value->>'totalUnits' IS NULL OR p_value->>'totalUnits' !~ '^(0|[1-9][0-9]{0,5})$'
    OR p_value->>'unavailableUnits' IS NULL OR p_value->>'unavailableUnits' !~ '^(0|[1-9][0-9]{0,5})$'
    OR (p_value->>'totalUnits')::integer>100000 OR (p_value->>'unavailableUnits')::integer>(p_value->>'totalUnits')::integer THEN
    PERFORM budograph_private.portal_fail('INVALID_RESOURCE_DELTA',409);END IF;
  ELSE
   IF p_value-'equipment' IS DISTINCT FROM v_old-'equipment' OR jsonb_typeof(p_value->'equipment') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_value->'equipment')<>jsonb_array_length(v_old->'equipment') OR EXISTS(
     SELECT 1 FROM jsonb_array_elements(p_value->'equipment') WITH ORDINALITY x(value,ordinality)
     WHERE jsonb_typeof(x.value)<>'object' OR NOT(x.value?&ARRAY['poolId','quantity']) OR x.value-ARRAY['poolId','quantity']<>'{}'::jsonb
      OR x.value->'poolId' IS DISTINCT FROM (v_old->'equipment'->(x.ordinality-1)::integer)->'poolId'
      OR x.value->>'quantity' IS NULL OR x.value->>'quantity' !~ '^(0|[1-9][0-9]{0,5})$' OR (x.value->>'quantity')::integer>100000) THEN
    PERFORM budograph_private.portal_fail('INVALID_RESOURCE_DELTA',409);END IF;
  END IF;
  IF p_native->>'outcome' IS DISTINCT FROM 'VALID' THEN PERFORM budograph_private.portal_fail('NATIVE_CONFLICT',409);END IF;
 END IF;
 v_new:=CASE WHEN p_action='RESOURCE_EDIT' THEN jsonb_set(v_doc,ARRAY[p_kind,v_index::text],p_value,FALSE) ELSE v_doc END;
 v_evidence:=jsonb_build_object('action',p_action,'collection',p_kind,'entityId',p_entity,'sourceDigest',p_source,'nativeDigest',p_native->>'nativeDigest','programRevision',v_pr+CASE WHEN p_action='RESOURCE_EDIT' THEN 1 ELSE 0 END);
 INSERT INTO budograph_private.portal_lifecycle_write(backend_pid,transaction_id,event_id,actor_member_id,kind,old_program_revision,new_document,decision_id,decision_action,decision_evidence)
 VALUES(pg_backend_pid(),txid_current(),p_event,v_mid,CASE WHEN p_action='RESOURCE_EDIT' THEN 'RESOURCE' ELSE 'DECISION' END,v_pr,v_new,v_decision,'portal_'||lower(p_action),v_evidence);
 IF p_action='RESOURCE_EDIT' THEN
  UPDATE public.seminar_program SET document=v_new,revision=revision+1,updated_at=v_stamp WHERE event_id=p_event;
  UPDATE public.portal_event_state SET source_program_revision=v_pr+1 WHERE event_id=p_event;
 END IF;
 v_eval:=budograph_private.portal_lifecycle_record_native(p_event,v_mid,p_source,p_native);
 IF p_action='RESOURCE_EDIT' THEN
  -- A candidate native PASS never clears the gate. A separate exact fresh
  -- recheck of the committed revision is required. Old conflict stays immutable.
  UPDATE public.portal_native_gate SET state='STALE',last_conflict_id=v_g.last_conflict_id WHERE event_id=p_event;
 END IF;
 INSERT INTO public.seminar_decision(id,event_id,actor_member_id,response_id,action,evidence) VALUES(v_decision,p_event,v_mid,NULL,'portal_'||lower(p_action),v_evidence);
 SELECT jsonb_agg(jsonb_build_object('groupId',g.value->'id','count',(SELECT count(*)::integer FROM public.portal_person pp WHERE pp.event_id=p_event AND pp.status='ACTIVE' AND pp.group_id::text=g.value->>'id')) ORDER BY g.value->>'id') INTO v_counts FROM jsonb_array_elements(v_doc->'groups') g;
 SELECT count(*)::integer INTO v_active FROM public.portal_person WHERE event_id=p_event AND status='ACTIVE';
 SELECT coalesce(sum((c->>'count')::integer),0)::integer INTO v_edges FROM jsonb_array_elements(v_doc->'sessions') ss CROSS JOIN LATERAL jsonb_array_elements(v_counts) c WHERE ss->'groupIds' ? (c->>'groupId');
 v_effect:=jsonb_build_object('action',p_action,'collection',p_kind,'entityId',p_entity,'programRevision',v_pr+CASE WHEN p_action='RESOURCE_EDIT' THEN 1 ELSE 0 END,
  'attendanceEpoch',v_s.attendance_epoch,'nativeState',(SELECT state FROM public.portal_native_gate WHERE event_id=p_event),'sourceDigest',p_source,'nativeDigest',p_native->>'nativeDigest','active',v_active,'counts',v_counts,'uniqueEdges',v_edges);
 PERFORM budograph_private.portal_control_save(p_event,v_mid,NULL,'LIFECYCLE',p_key,p_fingerprint,v_effect);
 DELETE FROM budograph_private.portal_lifecycle_write WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current() AND event_id=p_event;
 RETURN budograph_private.portal_lifecycle_receipt(p_event,p_user,p_key);
END $$;

CREATE FUNCTION budograph_private.portal_submit_change(p_event UUID,p_hash TEXT,p_kind TEXT,p_expected_root INTEGER,p_expected_config INTEGER,p_expected_person INTEGER,p_declaration JSONB,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_a JSONB;v_rid UUID;v_s public.portal_event_state;v_r public.portal_registration;v_p public.portal_person;v_c public.portal_command;
 v_rev INTEGER;v_pending TEXT;v_doc JSONB;v_stamp TIMESTAMPTZ:=clock_timestamp();v_key TEXT;
BEGIN
 PERFORM budograph_private.portal_event_lock(p_event);v_a:=budograph_private.portal_access_state(p_event,p_hash,FALSE);v_rid:=(v_a->>'requestId')::uuid;
 IF p_kind IS NULL OR p_kind NOT IN ('CORRECTION','WITHDRAWAL') OR p_key IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400);END IF;
 SELECT * INTO v_c FROM public.portal_command WHERE event_id=p_event AND actor_request_id=v_rid AND operation_kind=p_kind AND operation_key=p_key;
 IF FOUND THEN
  IF v_c.fingerprint IS DISTINCT FROM p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409);END IF;
  RETURN jsonb_build_object('requestId',v_rid,'revision',v_c.effect_revision,'requestVersion',v_c.resulting_request_version,'workflow','PENDING','replayed',true);
 END IF;
 SELECT document INTO v_doc FROM public.seminar_program WHERE event_id=p_event FOR SHARE;
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 SELECT * INTO v_r FROM public.portal_registration WHERE event_id=p_event AND id=v_rid FOR UPDATE;
 SELECT * INTO v_p FROM public.portal_person WHERE event_id=p_event AND id=v_r.canonical_person_id FOR UPDATE;
 IF v_s.attendance_mode IS DISTINCT FROM 'DERIVED' OR v_p.id IS NULL OR v_p.status<>'ACTIVE' OR v_p.primary_request_id<>v_rid THEN PERFORM budograph_private.portal_fail('INVALID_TRANSITION',409);END IF;
 IF v_r.version IS DISTINCT FROM p_expected_root THEN PERFORM budograph_private.portal_fail('STALE_REQUEST',409);END IF;
 IF v_s.config_version IS DISTINCT FROM p_expected_config THEN PERFORM budograph_private.portal_fail('STALE_CONFIG',409);END IF;
 IF v_p.version IS DISTINCT FROM p_expected_person THEN PERFORM budograph_private.portal_fail('STALE_PERSON',409);END IF;
 IF v_r.version>=2147483646 OR v_s.request_epoch>=2147483646 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);END IF;
 SELECT kind INTO v_pending FROM public.portal_registration_revision WHERE event_id=p_event AND request_id=v_rid AND revision=v_r.pending_revision;
 IF v_r.pending_revision IS NOT NULL AND NOT(p_kind='WITHDRAWAL' AND v_pending='CORRECTION') THEN PERFORM budograph_private.portal_fail('CHANGE_PENDING',409);END IF;
 v_rev:=coalesce(v_r.latest_revision,0)+1;
 IF p_kind='WITHDRAWAL' THEN
  IF p_declaration IS NOT NULL OR v_rev>33 OR EXISTS(SELECT 1 FROM public.portal_registration_revision WHERE event_id=p_event AND request_id=v_rid AND kind='WITHDRAWAL') THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409);END IF;
 ELSE
  PERFORM budograph_private.portal_require_open(p_event,p_expected_config);
  IF v_rev>32 OR p_declaration IS NULL OR NOT public.portal_initial_declaration_valid(p_declaration) OR octet_length(p_declaration::text)>8192
   OR p_declaration->>'blockId' IS DISTINCT FROM v_s.block_id::text OR p_declaration->'noticeVersion' IS DISTINCT FROM to_jsonb(v_s.config_version) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400);END IF;
  FOREACH v_key IN ARRAY ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment'] LOOP
   IF v_s.field_policy->v_key='false'::jsonb AND p_declaration?v_key AND p_declaration->v_key<>'null'::jsonb
    AND NOT(v_key='personalEquipment' AND p_declaration->v_key='[]'::jsonb) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400);END IF;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_doc->'groups') g JOIN jsonb_array_elements(v_doc->'clubs') c ON c.value->>'id'=g.value->>'clubId'
   WHERE (g.value->>'id')::uuid=ANY(v_s.allowed_group_ids) AND g.value->>'clubId'=p_declaration->>'clubId' AND c.value->>'confirmation'='confirmed'
    AND g.value->'compositionConfirmed'='true'::jsonb AND (p_declaration->>'preferredGroupId' IS NULL OR p_declaration->>'preferredGroupId'=g.value->>'id')) THEN PERFORM budograph_private.portal_fail('INCOMPATIBLE_GROUP',400);END IF;
 END IF;
 INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,base_participation_version,created_at,config_version_seen,notice_version)
 VALUES(p_event,v_rid,v_rev,p_kind,p_declaration,v_p.version,v_stamp,v_s.config_version,v_s.config_version);
 UPDATE public.portal_registration SET version=version+1,workflow='PENDING',latest_revision=v_rev,pending_revision=v_rev,prepared_review=NULL WHERE event_id=p_event AND id=v_rid;
 UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=p_event;
 INSERT INTO public.portal_command(event_id,id,actor_kind,actor_request_id,operation_kind,operation_key,fingerprint,effect_request_id,effect_revision,resulting_request_version,created_at)
 VALUES(p_event,gen_random_uuid(),'REQUEST',v_rid,p_kind,p_key,p_fingerprint,v_rid,v_rev,v_r.version+1,v_stamp);
 RETURN jsonb_build_object('requestId',v_rid,'revision',v_rev,'requestVersion',v_r.version+1,'workflow','PENDING','replayed',false);
END $$;

CREATE OR REPLACE FUNCTION budograph_private.portal_submit_initial(p_event UUID,p_hash TEXT,p_expected_root INTEGER,p_expected_config INTEGER,p_declaration JSONB,p_saved BOOLEAN,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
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
 IF r.canonical_person_id IS NOT NULL THEN PERFORM budograph_private.portal_fail('INVALID_TRANSITION',409);END IF;
 IF r.version IS DISTINCT FROM p_expected_root THEN PERFORM budograph_private.portal_fail('STALE_REQUEST',409); END IF;
 IF NOT(r.workflow='DRAFT' OR (r.workflow='CLOSED' AND r.last_decision='REJECTED')) THEN PERFORM budograph_private.portal_fail('CHANGE_PENDING',409); END IF;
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
 IF coalesce(r.latest_revision,0)>=32 THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;
 rev:=coalesce(r.latest_revision,0)+1;
 INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,base_participation_version,created_at,config_version_seen,notice_version)
  VALUES(p_event,rid,rev,'INITIAL',p_declaration,NULL,stamp,cfg.config_version,cfg.config_version);
 UPDATE public.portal_registration SET version=version+1,workflow='PENDING',latest_revision=rev,pending_revision=rev,
  privacy_expires_at=least(stamp+interval '720 hours',budograph_private.portal_event_deadline(p_event),(SELECT expires_at FROM public.portal_access WHERE event_id=p_event AND id=(a->>'codeId')::uuid)) WHERE event_id=p_event AND id=rid;
 UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=p_event;
 INSERT INTO public.portal_command(event_id,id,actor_kind,actor_request_id,actor_member_id,operation_kind,operation_key,fingerprint,effect_request_id,effect_revision,created_at)
  VALUES(p_event,gen_random_uuid(),'REQUEST',rid,NULL,'INITIAL',p_key,p_fingerprint,rid,rev,stamp);
 effect:=jsonb_build_object('requestId',rid,'revision',rev,'requestVersion',r.version+1,'workflow','PENDING','replayed',false);
 RETURN effect;
END $$;



CREATE OR REPLACE FUNCTION budograph_private.portal_self(p_event UUID,p_hash TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_a JSONB;v_r public.portal_registration;v_p public.portal_person;
BEGIN
 v_a:=budograph_private.portal_access_state(p_event,p_hash,FALSE);
 SELECT * INTO v_r FROM public.portal_registration WHERE event_id=p_event AND id=(v_a->>'requestId')::uuid;
 IF v_r.canonical_person_id IS NULL THEN RETURN v_a||jsonb_build_object('lastDecision',v_r.last_decision,'canResubmit',v_r.workflow='CLOSED' AND v_r.last_decision='REJECTED');END IF;
 SELECT * INTO v_p FROM public.portal_person WHERE event_id=p_event AND primary_request_id=v_r.id;
 RETURN v_a||jsonb_build_object('lastDecision',v_r.last_decision,'canResubmit',v_r.canonical_person_id IS NULL AND v_r.workflow='CLOSED' AND v_r.last_decision='REJECTED',
  'pendingRevision',v_r.pending_revision,'participationVersion',v_p.version,'acceptedRevision',v_p.accepted_revision,'participationStatus',v_p.status);
END $$;

CREATE OR REPLACE FUNCTION budograph_private.portal_operation(p_event UUID,p_user TEXT,p_hash TEXT,p_kind TEXT,p_key UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a JSONB;mid UUID;effect JSONB;
BEGIN
 IF p_key IS NULL OR p_kind IS NULL OR p_kind NOT IN ('INITIAL','CORRECTION','WITHDRAWAL','CONFIGURE','AVAILABILITY','REFRESH','LOGOUT','REVOKE_ACCESS')
  OR (p_user IS NULL)=(p_hash IS NULL) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 IF p_user IS NOT NULL THEN
  PERFORM 1 FROM public.event WHERE id=p_event AND archived_at IS NULL;
  IF NOT FOUND THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
  mid:=budograph_private.portal_member_lock(p_event,p_user);
  IF p_kind NOT IN ('CONFIGURE','AVAILABILITY','REVOKE_ACCESS') THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
  SELECT c.effect INTO effect FROM public.portal_control_command c WHERE c.event_id=p_event AND c.actor_member_id=mid AND c.operation_kind=p_kind AND c.operation_key=p_key;
 ELSE
  a:=budograph_private.portal_access_state(p_event,p_hash,FALSE);
  IF p_kind IN ('INITIAL','CORRECTION','WITHDRAWAL') THEN
   SELECT jsonb_build_object('requestId',c.effect_request_id,'revision',c.effect_revision,'requestVersion',CASE WHEN p_kind IN ('CORRECTION','WITHDRAWAL') THEN to_jsonb(c.resulting_request_version) ELSE a->'requestVersion' END,'workflow',CASE WHEN p_kind IN ('CORRECTION','WITHDRAWAL') THEN '"PENDING"'::jsonb ELSE a->'workflow' END) INTO effect
    FROM public.portal_command c WHERE c.event_id=p_event AND c.actor_request_id=(a->>'requestId')::uuid AND c.operation_kind=p_kind AND c.operation_key=p_key;
  ELSIF p_kind IN ('REFRESH','LOGOUT') THEN
   SELECT c.effect INTO effect FROM public.portal_control_command c WHERE c.event_id=p_event AND c.actor_session_id=(a->>'sessionId')::uuid AND c.operation_kind=p_kind AND c.operation_key=p_key;
  ELSE PERFORM budograph_private.portal_fail('NOT_FOUND',404);END IF;
 END IF;
 IF effect IS NULL THEN RETURN jsonb_build_object('outcome','UNKNOWN'); END IF;
 RETURN jsonb_build_object('outcome','COMMITTED','effect',effect);
END $$;


-- Existing v6 accepted CUTOVERs can be reused only when their original typed
-- receipt and the v6 writer-frozen native source are still exact. No READY root
-- is promoted, no invalid data is repaired, and unproven legacy state aborts.
CREATE FUNCTION budograph_private.portal_seed_guarded_cutover_gate(p_event UUID) RETURNS VOID
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_s public.portal_event_state;v_pr INTEGER;v_ev INTEGER;v_c public.portal_control_command;v_id UUID:=gen_random_uuid();v_basis TEXT;v_counts JSONB;v_n INTEGER;
BEGIN
 IF EXISTS(SELECT 1 FROM public.portal_native_gate WHERE event_id=p_event) THEN RETURN;END IF;
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=p_event;
 SELECT revision INTO v_pr FROM public.seminar_program WHERE event_id=p_event;
 SELECT version INTO v_ev FROM public.event WHERE id=p_event AND archived_at IS NULL;
 SELECT * INTO v_c FROM public.portal_control_command WHERE event_id=p_event AND operation_kind='CUTOVER' ORDER BY created_at,id LIMIT 1;
 SELECT count(*)::integer INTO v_n FROM public.portal_person WHERE event_id=p_event AND status='ACTIVE';
 SELECT jsonb_agg(jsonb_build_object('groupId',g.value->'id','count',(SELECT count(*)::integer FROM public.portal_person pp WHERE pp.event_id=p_event AND pp.status='ACTIVE' AND pp.group_id::text=g.value->>'id')) ORDER BY g.value->>'id')
 INTO v_counts FROM public.seminar_program sp CROSS JOIN LATERAL jsonb_array_elements(sp.document->'groups') g WHERE sp.event_id=p_event;
 IF v_s.attendance_mode IS DISTINCT FROM 'DERIVED' OR v_c.id IS NULL OR v_ev IS NULL OR v_s.registration_contract_id IS NULL
  OR v_s.source_program_revision IS DISTINCT FROM v_pr OR v_s.source_event_version IS DISTINCT FROM v_ev
  OR v_c.effect->'programRevision' IS DISTINCT FROM to_jsonb(v_pr) OR v_c.effect->'attendanceEpoch' IS DISTINCT FROM to_jsonb(v_s.attendance_epoch)
  OR v_c.effect->'counts' IS DISTINCT FROM v_counts OR v_c.effect->'active' IS DISTINCT FROM to_jsonb(v_n) OR v_n NOT BETWEEN 1 AND 60
  OR v_c.effect->>'sourceDigest' IS NULL OR v_c.effect->>'sourceDigest' !~ '^[a-f0-9]{64}$'
  OR EXISTS(SELECT 1 FROM public.portal_person pp WHERE pp.event_id=p_event AND (pp.status<>'ACTIVE' OR pp.version<>1 OR pp.access_epoch<>1 OR pp.confirmed_by_member_id<>v_c.actor_member_id)) THEN
  PERFORM budograph_private.portal_fail('LEGACY_NATIVE_PROVENANCE_UNPROVEN',409);END IF;
 v_basis:=budograph_private.portal_native_basis_digest(p_event);
 INSERT INTO public.portal_native_evaluation(event_id,id,program_revision,attendance_epoch,event_version,contract_id,source_digest,native_digest,sql_basis_digest,outcome,blockers,basis,evaluated_by_member_id)
 VALUES(p_event,v_id,v_pr,v_s.attendance_epoch,v_ev,v_s.registration_contract_id,v_c.effect->>'sourceDigest',v_basis,v_basis,'VALID','[]','GUARDED_V6_CUTOVER',v_c.actor_member_id);
 INSERT INTO public.portal_native_gate(event_id,version,state,program_revision,attendance_epoch,event_version,contract_id,evaluation_id)
 VALUES(p_event,1,'VALID',v_pr,v_s.attendance_epoch,v_ev,v_s.registration_contract_id,v_id);
END $$;
DO $$ DECLARE v_event UUID;BEGIN
 FOR v_event IN SELECT event_id FROM public.portal_event_state WHERE attendance_mode='DERIVED' ORDER BY event_id LOOP
  PERFORM budograph_private.portal_seed_guarded_cutover_gate(v_event);
 END LOOP;
END $$;
ALTER FUNCTION budograph_private.portal_cutover(UUID,TEXT,UUID,TEXT,TEXT,JSONB,BOOLEAN,BOOLEAN) RENAME TO portal_cutover_v6_core;
REVOKE ALL ON FUNCTION budograph_private.portal_cutover_v6_core(UUID,TEXT,UUID,TEXT,TEXT,JSONB,BOOLEAN,BOOLEAN) FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;
CREATE FUNCTION budograph_private.portal_cutover(p_event UUID,p_user TEXT,p_key UUID,p_fingerprint TEXT,p_source TEXT,p_counts JSONB,p_complete BOOLEAN,p_discrepancies BOOLEAN) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_prior JSONB;v_result JSONB;
BEGIN
 v_prior:=budograph_private.portal_cutover_receipt(p_event,p_user,p_key);
 IF v_prior->>'outcome'='COMMITTED' THEN
  IF v_prior->>'intentFingerprint' IS DISTINCT FROM p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409);END IF;
  RETURN v_prior;
 END IF;
 v_result:=budograph_private.portal_cutover_v6_core(p_event,p_user,p_key,p_fingerprint,p_source,p_counts,p_complete,p_discrepancies);
 PERFORM budograph_private.portal_seed_guarded_cutover_gate(p_event);
 RETURN v_result;
END $$;

CREATE FUNCTION budograph_private.portal_assert_publication_ready(p_event UUID,p_user TEXT,p_expected_program INTEGER,p_expected_attendance INTEGER) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_g public.portal_native_gate;v_s public.portal_event_state;v_pr INTEGER;
BEGIN
 -- This is only a locked assertion contract for future D7. It does not publish.
 PERFORM budograph_private.portal_event_lock(p_event);PERFORM budograph_private.portal_member_lock(p_event,p_user);
 SELECT revision INTO v_pr FROM public.seminar_program WHERE event_id=p_event FOR UPDATE;
 SELECT * INTO v_s FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 SELECT * INTO v_g FROM public.portal_native_gate WHERE event_id=p_event FOR UPDATE;
 IF v_s.attendance_mode IS DISTINCT FROM 'DERIVED' OR v_pr IS DISTINCT FROM p_expected_program OR v_s.attendance_epoch IS DISTINCT FROM p_expected_attendance
  OR v_g.state IS DISTINCT FROM 'VALID' OR v_g.program_revision IS DISTINCT FROM v_pr OR v_g.attendance_epoch IS DISTINCT FROM v_s.attendance_epoch
  OR NOT EXISTS(SELECT 1 FROM public.portal_native_evaluation e WHERE e.event_id=p_event AND e.id=v_g.evaluation_id AND e.outcome='VALID' AND e.sql_basis_digest=budograph_private.portal_native_basis_digest(p_event)) THEN
  PERFORM budograph_private.portal_fail('PUBLICATION_BLOCKED',409);END IF;
 IF EXISTS(SELECT 1 FROM public.portal_person pp JOIN public.portal_registration r ON r.event_id=pp.event_id AND r.id=pp.primary_request_id
  JOIN public.portal_registration_revision v ON v.event_id=r.event_id AND v.request_id=r.id AND v.revision=r.pending_revision
  WHERE pp.event_id=p_event AND pp.status='ACTIVE' AND (v.kind='WITHDRAWAL' OR (v.kind='CORRECTION' AND
   (v.declaration->>'clubId' IS DISTINCT FROM pp.club_id::text OR v.declaration->>'blockId' IS DISTINCT FROM pp.block_id::text
    OR (v.declaration->>'preferredGroupId' IS NOT NULL AND v.declaration->>'preferredGroupId'<>pp.group_id::text))))) THEN
  PERFORM budograph_private.portal_fail('PUBLICATION_BLOCKED',409);END IF;
 RETURN jsonb_build_object('ready',true,'programRevision',v_pr,'attendanceEpoch',v_s.attendance_epoch,'publicationPerformed',false);
END $$;

DO $$ DECLARE v_table TEXT;BEGIN
 FOREACH v_table IN ARRAY ARRAY['portal_native_gate','portal_person','portal_event_state','seminar_program'] LOOP
  EXECUTE format('CREATE CONSTRAINT TRIGGER portal_native_consistent_v7 AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_native_gate_consistency()',v_table);
 END LOOP;
END $$;
-- Exact ACL closure: only bounded current-authority entrypoints are executable
-- by the existing trusted backend role. Internal contexts/proof writers remain
-- inaccessible even when a caller forges application GUCs.
DO $$ DECLARE v_function TEXT;BEGIN
 FOR v_function IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='budograph_private' AND (p.proname LIKE 'portal_lifecycle_%' OR p.proname LIKE 'portal_native_%'
   OR p.proname IN ('portal_resource_restore','portal_submit_change','portal_seed_guarded_cutover_gate','portal_assert_publication_ready','portal_cutover_v6_core')) LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,budograph_runtime,anon,authenticated,service_role',v_function);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION
 budograph_private.portal_lifecycle_snapshot(UUID,TEXT),budograph_private.portal_lifecycle_receipt(UUID,TEXT,UUID),
 budograph_private.portal_lifecycle_commit(UUID,TEXT,UUID,TEXT,TEXT,JSONB,JSONB,JSONB,BOOLEAN),
 budograph_private.portal_resource_restore(UUID,TEXT,UUID,TEXT,TEXT,TEXT,UUID,TEXT,INTEGER,JSONB,JSONB),
 budograph_private.portal_submit_change(UUID,TEXT,TEXT,INTEGER,INTEGER,INTEGER,JSONB,UUID,TEXT),
 budograph_private.portal_assert_publication_ready(UUID,TEXT,INTEGER,INTEGER),
 budograph_private.portal_cutover(UUID,TEXT,UUID,TEXT,TEXT,JSONB,BOOLEAN,BOOLEAN)
 TO budograph_runtime;
