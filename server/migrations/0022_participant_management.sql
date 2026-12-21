-- SPDX-License-Identifier: GPL-3.0-only
-- NOIT-03C1: immutable admission evidence and MANUAL review, never activation.
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$ BEGIN
 IF current_user<>'budograph_migrator' OR session_user<>'postgres' OR current_database()<>'postgres' THEN
  RAISE EXCEPTION 'Verified isolated migrator identity required.';
 END IF;
END $$;

CREATE TABLE public.portal_registration_contract (
 event_id UUID NOT NULL REFERENCES public.portal_event_state(event_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 id UUID NOT NULL, created_config_version INTEGER NOT NULL CHECK(created_config_version BETWEEN 1 AND 2147483646),
 config JSONB NOT NULL CHECK(jsonb_typeof(config)='object' AND octet_length(config::text)<=16384),
 public_info JSONB NOT NULL CHECK(jsonb_typeof(public_info)='object' AND octet_length(public_info::text)<=16384),
 group_display JSONB NOT NULL CHECK(jsonb_typeof(group_display)='array' AND octet_length(group_display::text)<=16384),
 source_event_version INTEGER NOT NULL CHECK(source_event_version BETWEEN 1 AND 2147483646),
 source_program_revision INTEGER NOT NULL CHECK(source_program_revision BETWEEN 1 AND 2147483646),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 PRIMARY KEY(event_id,id), UNIQUE(event_id,created_config_version)
);
ALTER TABLE public.portal_event_state ADD COLUMN registration_contract_id UUID,
 ADD CONSTRAINT portal_current_contract_fk FOREIGN KEY(event_id,registration_contract_id)
 REFERENCES public.portal_registration_contract(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- Separate immutable bindings avoid modifying a single byte of old revisions.
CREATE TABLE public.portal_revision_admission (
 event_id UUID NOT NULL, request_id UUID NOT NULL, revision INTEGER NOT NULL,
 contract_id UUID NOT NULL, admitted_notice_version INTEGER NOT NULL CHECK(admitted_notice_version BETWEEN 1 AND 2147483646),
 PRIMARY KEY(event_id,request_id,revision),
 FOREIGN KEY(event_id,request_id,revision) REFERENCES public.portal_registration_revision(event_id,request_id,revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(event_id,contract_id) REFERENCES public.portal_registration_contract(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE public.portal_registration DROP CONSTRAINT portal_registration_workflow_check;
-- Remove only the original aggregate workflow check, identified by its exact columns.
DO $$ DECLARE n TEXT; BEGIN
 SELECT conname INTO STRICT n FROM pg_constraint WHERE conrelid='public.portal_registration'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) LIKE '%workflow = %DRAFT%latest_revision IS NULL%';
 EXECUTE format('ALTER TABLE public.portal_registration DROP CONSTRAINT %I',n);
END $$;
ALTER TABLE public.portal_registration ADD COLUMN prepared_review JSONB,
 ADD CONSTRAINT portal_management_workflow CHECK(workflow IN ('DRAFT','PENDING','READY_FOR_CUTOVER','CLOSED')),
 ADD CONSTRAINT portal_management_review CHECK(prepared_review IS NULL OR (jsonb_typeof(prepared_review)='object' AND octet_length(prepared_review::text)<=2048)),
 ADD CONSTRAINT portal_management_root_state CHECK(
  (workflow='DRAFT' AND latest_revision IS NULL AND pending_revision IS NULL AND last_decision='NONE' AND prepared_review IS NULL)
  OR (workflow='PENDING' AND latest_revision IS NOT NULL AND pending_revision IS NOT NULL AND pending_revision=latest_revision AND prepared_review IS NULL)
  OR (workflow='READY_FOR_CUTOVER' AND latest_revision IS NOT NULL AND pending_revision IS NOT NULL AND pending_revision=latest_revision AND prepared_review IS NOT NULL)
  OR (workflow='CLOSED' AND latest_revision IS NOT NULL AND pending_revision IS NULL AND last_decision='REJECTED' AND prepared_review IS NULL));
ALTER TABLE public.portal_control_command DROP CONSTRAINT portal_control_command_operation_kind_check;
DO $$ DECLARE n TEXT; BEGIN
 SELECT conname INTO STRICT n FROM pg_constraint WHERE conrelid='public.portal_control_command'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) LIKE '%actor_kind = %ORGANIZER%actor_member_id IS NOT NULL%';
 EXECUTE format('ALTER TABLE public.portal_control_command DROP CONSTRAINT %I',n);
END $$;
ALTER TABLE public.portal_control_command
 ADD CONSTRAINT portal_control_kind_v5 CHECK(operation_kind IN ('CONFIGURE','AVAILABILITY','REFRESH','LOGOUT','REVOKE_ACCESS','REVIEW_BATCH')),
 ADD CONSTRAINT portal_control_actor_v5 CHECK(
  (actor_kind='ORGANIZER' AND actor_member_id IS NOT NULL AND actor_session_id IS NULL AND actor_session_kind IS NULL AND operation_kind IN ('CONFIGURE','AVAILABILITY','REVOKE_ACCESS','REVIEW_BATCH'))
  OR (actor_kind='SESSION' AND actor_member_id IS NULL AND actor_session_id IS NOT NULL AND actor_session_kind IS NOT DISTINCT FROM 'SESSION' AND operation_kind IN ('REFRESH','LOGOUT')));
ALTER TABLE public.portal_command DROP CONSTRAINT portal_command_operation_kind_check;
DO $$ DECLARE n TEXT; BEGIN
 SELECT conname INTO STRICT n FROM pg_constraint WHERE conrelid='public.portal_command'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) LIKE '%actor_kind = %REQUEST%actor_request_id IS NOT NULL%';
 EXECUTE format('ALTER TABLE public.portal_command DROP CONSTRAINT %I',n);
END $$;
ALTER TABLE public.portal_command ADD COLUMN batch_id UUID,
 ADD COLUMN resulting_request_version INTEGER CHECK(resulting_request_version BETWEEN 1 AND 2147483646),
 ADD COLUMN reviewed_selection JSONB CHECK(reviewed_selection IS NULL OR (jsonb_typeof(reviewed_selection)='object' AND octet_length(reviewed_selection::text)<=2048)),
 ADD CONSTRAINT portal_command_kind_v5 CHECK(operation_kind IN ('INITIAL','REJECT','PREPARE')),
 ADD CONSTRAINT portal_command_actor_v5 CHECK(
  (actor_kind='REQUEST' AND actor_request_id IS NOT NULL AND actor_member_id IS NULL AND operation_kind='INITIAL' AND actor_request_id=effect_request_id AND batch_id IS NULL AND reviewed_selection IS NULL)
  OR (actor_kind='ORGANIZER' AND actor_request_id IS NULL AND actor_member_id IS NOT NULL AND operation_kind IN ('REJECT','PREPARE'))),
 ADD CONSTRAINT portal_decision_batch_fk FOREIGN KEY(event_id,batch_id) REFERENCES public.portal_control_command(event_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 ADD CONSTRAINT portal_decision_batch_request UNIQUE(event_id,batch_id,effect_request_id);
CREATE INDEX portal_management_decision_history ON public.portal_command(event_id,effect_request_id,created_at,id);
CREATE INDEX portal_management_submitted ON public.portal_registration_revision(event_id,created_at,request_id,revision);

DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['portal_registration_contract','portal_revision_admission'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,budograph_runtime,anon,authenticated,service_role',t);
  EXECUTE format('CREATE TRIGGER portal_management_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation()',t);
  EXECUTE format('CREATE TRIGGER portal_event_lock BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.portal_intake_lock_event()',t);
 END LOOP;
END $$;

ALTER FUNCTION budograph_private.portal_configure(UUID,TEXT,INTEGER,INTEGER,INTEGER,JSONB,JSONB,JSONB,UUID,TEXT) RENAME TO portal_configure_v4;
REVOKE ALL ON FUNCTION budograph_private.portal_configure_v4(UUID,TEXT,INTEGER,INTEGER,INTEGER,JSONB,JSONB,JSONB,UUID,TEXT) FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;
CREATE FUNCTION budograph_private.portal_configure(p_event UUID,p_user TEXT,p_expected INTEGER,p_event_version INTEGER,p_program_revision INTEGER,p_config JSONB,p_info JSONB,p_display JSONB,p_key UUID,p_fingerprint TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result JSONB; cid UUID;
BEGIN
 result:=budograph_private.portal_configure_v4(p_event,p_user,p_expected,p_event_version,p_program_revision,p_config,p_info,p_display,p_key,p_fingerprint);
 IF result->'replayed'='false'::jsonb THEN
  cid:=gen_random_uuid();
  INSERT INTO public.portal_registration_contract(event_id,id,created_config_version,config,public_info,group_display,source_event_version,source_program_revision)
   VALUES(p_event,cid,(result->>'configVersion')::integer,p_config,p_info,p_display,p_event_version,p_program_revision);
  UPDATE public.portal_event_state SET registration_contract_id=cid WHERE event_id=p_event;
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION budograph_private.portal_bind_admission() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid UUID;
BEGIN
 SELECT registration_contract_id INTO cid FROM public.portal_event_state WHERE event_id=NEW.event_id;
 IF cid IS NOT NULL THEN
  INSERT INTO public.portal_revision_admission(event_id,request_id,revision,contract_id,admitted_notice_version)
   VALUES(NEW.event_id,NEW.request_id,NEW.revision,cid,NEW.notice_version);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER portal_admission_binding AFTER INSERT ON public.portal_registration_revision FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_bind_admission();

-- Complete relevant candidate, with stable digest and no queue-wide epoch.
CREATE FUNCTION budograph_private.portal_review_candidate(p_event UUID,p_request UUID,p_group UUID,p_distinct BOOLEAN) RETURNS JSONB
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.portal_registration; v public.portal_registration_revision; s public.portal_event_state; c public.portal_registration_contract;
 a public.portal_revision_admission; e public.event; doc JSONB; pr INTEGER; g UUID; groups UUID[]; duplicates JSONB; reasons TEXT[]:=ARRAY[]::TEXT[]; result JSONB; expired BOOLEAN;
BEGIN
 SELECT * INTO r FROM public.portal_registration WHERE event_id=p_event AND id=p_request;
 IF NOT FOUND THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
 SELECT * INTO s FROM public.portal_event_state WHERE event_id=p_event;
 SELECT * INTO e FROM public.event WHERE id=p_event;
 SELECT document,revision INTO doc,pr FROM public.seminar_program WHERE event_id=p_event;
 SELECT * INTO v FROM public.portal_registration_revision WHERE event_id=p_event AND request_id=p_request AND revision=r.latest_revision;
 SELECT * INTO a FROM public.portal_revision_admission WHERE event_id=p_event AND request_id=p_request AND revision=r.latest_revision;
 SELECT * INTO c FROM public.portal_registration_contract WHERE event_id=p_event AND id=a.contract_id;
 expired:=r.privacy_expires_at IS NULL OR r.privacy_expires_at<=clock_timestamp() OR budograph_private.portal_event_deadline(p_event)<=clock_timestamp();
 IF expired THEN reasons:=array_append(reasons,'ACCESS_EXPIRED'); END IF;
 IF r.workflow NOT IN ('PENDING','READY_FOR_CUTOVER') THEN reasons:=array_append(reasons,'NOT_PENDING'); END IF;
 IF a.contract_id IS NULL OR c.id IS NULL OR a.admitted_notice_version IS DISTINCT FROM v.notice_version THEN reasons:=array_append(reasons,'CONTRACT_UNPROVEN');
 ELSIF a.contract_id IS DISTINCT FROM s.registration_contract_id THEN reasons:=array_append(reasons,'CONTRACT_CHANGED'); END IF;
 IF s.source_event_version IS DISTINCT FROM e.version OR s.source_program_revision IS DISTINCT FROM pr OR e.archived_at IS NOT NULL OR s.attendance_mode<>'MANUAL' THEN reasons:=array_append(reasons,'SOURCE_CHANGED'); END IF;
 IF v.declaration IS NULL OR NOT public.portal_initial_declaration_valid(v.declaration) OR v.declaration->>'blockId' IS DISTINCT FROM s.block_id::text THEN reasons:=array_append(reasons,'INVALID_DECLARATION'); END IF;
 SELECT array_agg((x.value->>'id')::uuid ORDER BY x.value->>'id') INTO groups FROM jsonb_array_elements(doc->'groups') x
  JOIN jsonb_array_elements(doc->'clubs') club ON club.value->>'id'=x.value->>'clubId'
  WHERE (x.value->>'id')::uuid=ANY(s.allowed_group_ids) AND x.value->>'clubId'=v.declaration->>'clubId'
  AND x.value->'compositionConfirmed'='true'::jsonb AND club.value->>'confirmation'='confirmed';
 g:=coalesce(p_group,(r.prepared_review->>'groupId')::uuid,(v.declaration->>'preferredGroupId')::uuid,CASE WHEN cardinality(groups)=1 THEN groups[1] END);
 IF g IS NULL OR NOT coalesce(g=ANY(groups),FALSE) THEN reasons:=array_append(reasons,'ASSIGNMENT_REQUIRED'); END IF;
 SELECT coalesce(jsonb_agg(q.id ORDER BY q.id),'[]'::jsonb) INTO duplicates FROM public.portal_registration q
 JOIN public.portal_registration_revision qr ON qr.event_id=q.event_id AND qr.request_id=q.id AND qr.revision=q.latest_revision
 WHERE q.event_id=p_event AND q.id<>p_request AND q.workflow IN ('PENDING','READY_FOR_CUTOVER') AND q.privacy_expires_at>clock_timestamp()
 AND ((lower(regexp_replace(qr.declaration->>'displayName','[[:space:]]+',' ','g'))=lower(regexp_replace(v.declaration->>'displayName','[[:space:]]+',' ','g')) AND qr.declaration->>'clubId'=v.declaration->>'clubId')
  OR (nullif(v.declaration->>'contactEmail','') IS NOT NULL AND lower(qr.declaration->>'contactEmail')=lower(v.declaration->>'contactEmail')));
 IF jsonb_array_length(duplicates)>0 AND p_distinct IS DISTINCT FROM TRUE THEN reasons:=array_append(reasons,'DUPLICATE_REVIEW_REQUIRED'); END IF;
 result:=jsonb_build_object('id',r.id,'version',r.version,'revision',r.latest_revision,'workflow',r.workflow,'lastDecision',r.last_decision,
  'declaration',CASE WHEN expired THEN NULL ELSE v.declaration END,'submittedAt',v.created_at,'privacyExpiresAt',r.privacy_expires_at,
  'contractId',a.contract_id,'currentContractId',s.registration_contract_id,'noticeVersion',v.notice_version,
  'groupId',g,'compatibleGroupIds',coalesce(to_jsonb(groups),'[]'::jsonb),'duplicates',CASE WHEN expired THEN '[]'::jsonb ELSE duplicates END,
  'distinctPersonAcknowledged',coalesce(p_distinct,FALSE),'reasons',to_jsonb(reasons),'preparedReview',r.prepared_review,
  'source',jsonb_build_object('eventVersion',e.version,'programRevision',pr,'configVersion',s.config_version,'attendanceEpoch',s.attendance_epoch),
  'admittedNotice',CASE WHEN expired THEN NULL ELSE c.public_info->'noticeText' END);
 RETURN result||jsonb_build_object('fingerprint',encode(sha256(convert_to(result::text,'UTF8')),'hex'));
END $$;

CREATE FUNCTION budograph_private.portal_management_snapshot(p_event UUID,p_user TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID; s public.portal_event_state; doc JSONB; items JSONB;
BEGIN
 -- Short management transactions acquire the existing Event writer gate first.
 -- This permits atomic preview revalidation without granting runtime table DML.
 PERFORM budograph_private.portal_event_lock(p_event);
 mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT * INTO s FROM public.portal_event_state WHERE event_id=p_event;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public.event WHERE id=p_event AND archived_at IS NOT NULL) THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
 SELECT document INTO doc FROM public.seminar_program WHERE event_id=p_event;
 SELECT coalesce(jsonb_agg(budograph_private.portal_review_candidate(p_event,r.id,NULL,FALSE) ORDER BY r.id),'[]'::jsonb) INTO items FROM public.portal_registration r WHERE event_id=p_event;
 RETURN jsonb_build_object('eventId',p_event,'memberId',mid,'items',items,'groups',doc->'groups','clubs',doc->'clubs','queueEpoch',s.request_epoch);
END $$;

CREATE FUNCTION budograph_private.portal_management_detail(p_event UUID,p_user TEXT,p_request UUID,p_revision INTEGER DEFAULT NULL) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID; item JSONB; revisions JSONB; decisions JSONB;
BEGIN
 mid:=budograph_private.portal_member_lock(p_event,p_user);item:=budograph_private.portal_review_candidate(p_event,p_request,NULL,FALSE);
 IF item->'reasons' ? 'ACCESS_EXPIRED' THEN PERFORM budograph_private.portal_fail('NOT_FOUND',404); END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.revision),'[]'::jsonb) INTO revisions FROM
  (SELECT v.revision,v.kind,
    CASE WHEN v.revision=coalesce(p_revision,(item->>'revision')::integer) THEN v.declaration ELSE NULL END declaration,
    v.created_at,v.notice_version,
    CASE WHEN v.revision=coalesce(p_revision,(item->>'revision')::integer) THEN
      jsonb_build_object(
        'status',CASE WHEN a.admitted_notice_version=v.notice_version AND c.id IS NOT NULL AND jsonb_typeof(c.public_info->'noticeText')='string' THEN 'PROVEN' ELSE 'UNPROVEN' END,
        'contractId',CASE WHEN a.admitted_notice_version=v.notice_version AND c.id IS NOT NULL AND jsonb_typeof(c.public_info->'noticeText')='string' THEN c.id ELSE NULL END,
        'noticeVersion',v.notice_version,
        'noticeText',CASE WHEN a.admitted_notice_version=v.notice_version AND c.id IS NOT NULL AND jsonb_typeof(c.public_info->'noticeText')='string' THEN c.public_info->'noticeText' ELSE NULL END)
    ELSE NULL END admission
   FROM public.portal_registration_revision v
   LEFT JOIN public.portal_revision_admission a ON a.event_id=v.event_id AND a.request_id=v.request_id AND a.revision=v.revision
   LEFT JOIN public.portal_registration_contract c ON c.event_id=a.event_id AND c.id=a.contract_id
   WHERE v.event_id=p_event AND v.request_id=p_request) x;
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at,x.id),'[]'::jsonb) INTO decisions FROM
  (SELECT id,operation_kind,actor_member_id,effect_revision,resulting_request_version,reviewed_selection,created_at,batch_id FROM public.portal_command WHERE event_id=p_event AND effect_request_id=p_request AND actor_kind='ORGANIZER') x;
 RETURN jsonb_build_object('item',item,'revisions',revisions,'decisions',decisions);
END $$;

CREATE FUNCTION budograph_private.portal_review_receipt(p_event UUID,p_user TEXT,p_key UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID; b public.portal_control_command; results JSONB;
BEGIN
 mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT * INTO b FROM public.portal_control_command WHERE event_id=p_event AND actor_member_id=mid AND operation_kind='REVIEW_BATCH' AND operation_key=p_key;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','UNKNOWN'); END IF;
 SELECT jsonb_agg(jsonb_build_object('requestId',effect_request_id,'revision',effect_revision,'requestVersion',resulting_request_version,'action',operation_kind,'outcome','APPLIED') ORDER BY effect_request_id) INTO results
  FROM public.portal_command WHERE event_id=p_event AND batch_id=b.id;
 RETURN jsonb_build_object('outcome','COMMITTED','operationKey',p_key,'intentFingerprint',b.fingerprint,'effect',b.effect,'results',results);
END $$;

CREATE FUNCTION budograph_private.portal_review_batch(p_event UUID,p_user TEXT,p_key UUID,p_fingerprint TEXT,p_action TEXT,p_items JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid UUID; e public.event; b public.portal_control_command; item JSONB; current_item JSONB; rid UUID; group_id UUID; ack BOOLEAN; bid UUID:=gen_random_uuid(); n INTEGER; rev INTEGER; selection JSONB; stamp TIMESTAMPTZ:=clock_timestamp();
BEGIN
 e:=budograph_private.portal_event_lock(p_event);mid:=budograph_private.portal_member_lock(p_event,p_user);
 SELECT * INTO b FROM public.portal_control_command WHERE event_id=p_event AND actor_member_id=mid AND operation_kind='REVIEW_BATCH' AND operation_key=p_key;
 IF FOUND THEN
  IF b.fingerprint IS DISTINCT FROM p_fingerprint THEN PERFORM budograph_private.portal_fail('IDEMPOTENCY_CONFLICT',409); END IF;
  RETURN budograph_private.portal_review_receipt(p_event,p_user,p_key);
 END IF;
 IF p_key IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_action IS NULL OR p_action NOT IN ('PREPARE','REJECT') OR p_items IS NULL OR jsonb_typeof(p_items)<>'array' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 n:=jsonb_array_length(p_items);
 IF n NOT BETWEEN 1 AND 120 OR (p_action='REJECT' AND n<>1) OR octet_length(p_items::text)>65536 OR
  (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_items))<>n OR
  (p_action='PREPARE' AND (SELECT count(DISTINCT value->>'personId') FROM jsonb_array_elements(p_items))<>n) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 PERFORM 1 FROM public.portal_event_state WHERE event_id=p_event FOR UPDATE;
 PERFORM 1 FROM public.portal_registration WHERE event_id=p_event AND id IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(p_items)) ORDER BY id FOR UPDATE;
 FOR item IN SELECT value FROM jsonb_array_elements(p_items) ORDER BY value->>'id' LOOP
  IF jsonb_typeof(item)<>'object' OR NOT(item ?& ARRAY['id','fingerprint','groupId','personId','distinctPersonAcknowledged']) OR item-ARRAY['id','fingerprint','groupId','personId','distinctPersonAcknowledged']<>'{}'::jsonb THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
  rid:=(item->>'id')::uuid;group_id:=(item->>'groupId')::uuid;ack:=(item->>'distinctPersonAcknowledged')::boolean;
  current_item:=budograph_private.portal_review_candidate(p_event,rid,group_id,ack);
  IF current_item->>'fingerprint' IS DISTINCT FROM item->>'fingerprint' OR (current_item->'reasons') - (CASE WHEN p_action='REJECT' THEN ARRAY['ASSIGNMENT_REQUIRED','DUPLICATE_REVIEW_REQUIRED'] ELSE ARRAY[]::TEXT[] END) <>'[]'::jsonb
   OR (current_item->>'version')::integer>=2147483646 THEN PERFORM budograph_private.portal_fail('STALE_REQUEST',409); END IF;
  IF p_action='PREPARE' AND ((item->>'personId')::uuid IS NULL OR EXISTS(SELECT 1 FROM public.portal_registration WHERE event_id=p_event AND id<>rid AND prepared_review->>'personId'=item->>'personId')) THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 END LOOP;
 IF (SELECT request_epoch FROM public.portal_event_state WHERE event_id=p_event)>2147483646-n THEN PERFORM budograph_private.portal_fail('REVISION_EXHAUSTED',409); END IF;
 INSERT INTO public.portal_control_command(event_id,id,actor_kind,actor_member_id,operation_kind,operation_key,fingerprint,effect,created_at)
  VALUES(p_event,bid,'ORGANIZER',mid,'REVIEW_BATCH',p_key,p_fingerprint,jsonb_build_object('batchId',bid,'action',p_action,'count',n),stamp);
 FOR item IN SELECT value FROM jsonb_array_elements(p_items) ORDER BY value->>'id' LOOP
  rid:=(item->>'id')::uuid;SELECT pending_revision INTO rev FROM public.portal_registration WHERE event_id=p_event AND id=rid;
  selection:=CASE WHEN p_action='PREPARE' THEN jsonb_build_object('personId',(item->>'personId')::uuid,'groupId',(item->>'groupId')::uuid,'resolution',CASE WHEN (item->>'distinctPersonAcknowledged')::boolean THEN 'DISTINCT' ELSE 'NEW' END,'distinctPersonAcknowledged',(item->>'distinctPersonAcknowledged')::boolean,'requestRevision',rev,'configVersion',(SELECT config_version FROM public.portal_event_state WHERE event_id=p_event),'programRevision',(SELECT revision FROM public.seminar_program WHERE event_id=p_event)) ELSE NULL END;
  UPDATE public.portal_registration SET version=version+1,workflow=CASE WHEN p_action='PREPARE' THEN 'READY_FOR_CUTOVER' ELSE 'CLOSED' END,
   pending_revision=CASE WHEN p_action='PREPARE' THEN pending_revision ELSE NULL END,last_decision=CASE WHEN p_action='REJECT' THEN 'REJECTED' ELSE last_decision END,prepared_review=selection WHERE event_id=p_event AND id=rid;
  INSERT INTO public.portal_command(event_id,id,actor_kind,actor_member_id,operation_kind,operation_key,fingerprint,effect_request_id,effect_revision,created_at,batch_id,resulting_request_version,reviewed_selection)
   VALUES(p_event,gen_random_uuid(),'ORGANIZER',mid,p_action,gen_random_uuid(),p_fingerprint,rid,rev,stamp,bid,(SELECT version FROM public.portal_registration WHERE event_id=p_event AND id=rid),selection);
 END LOOP;
 UPDATE public.portal_event_state SET request_epoch=request_epoch+n WHERE event_id=p_event;
 RETURN budograph_private.portal_review_receipt(p_event,p_user,p_key);
END $$;

-- Explicit new INITIAL, same root, unchanged old revisions and original-key retry.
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

ALTER TABLE budograph_private.portal_rate_window DROP CONSTRAINT portal_rate_window_scope_check;
ALTER TABLE budograph_private.portal_rate_window ADD CONSTRAINT portal_rate_scope_v5 CHECK(scope IN ('START15','START24','MUTATION','READ_SESSION','READ_EVENT','REVIEW_PREVIEW','REVIEW_WRITE'));
CREATE OR REPLACE FUNCTION budograph_private.consume_portal_limits(p_rules JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item JSONB;k TEXT;sc TEXT;lim INTEGER;span INTERVAL;stamp TIMESTAMPTZ;old budograph_private.portal_rate_window;v TIMESTAMPTZ[];retry INTEGER:=0;missing INTEGER;
BEGIN
 IF jsonb_typeof(p_rules) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rules) NOT BETWEEN 1 AND 2 THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
 IF (SELECT count(DISTINCT value->>'key') FROM jsonb_array_elements(p_rules))<>jsonb_array_length(p_rules) THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
 PERFORM pg_advisory_xact_lock(43160,21);stamp:=clock_timestamp();
 FOR item IN SELECT value FROM jsonb_array_elements(p_rules) ORDER BY value->>'key' LOOP
  k:=item->>'key';sc:=item->>'scope';
  IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT(item ?& ARRAY['key','scope']) OR item-ARRAY['key','scope']<>'{}'::jsonb
   OR k IS NULL OR k !~ '^[a-f0-9]{64}$' OR sc IS NULL OR sc NOT IN ('START15','START24','MUTATION','READ_SESSION','READ_EVENT','REVIEW_PREVIEW','REVIEW_WRITE') THEN PERFORM budograph_private.portal_fail('CONTROLS_UNAVAILABLE',503); END IF;
  lim:=CASE sc WHEN 'START15' THEN 5 WHEN 'START24' THEN 20 WHEN 'MUTATION' THEN 10 WHEN 'READ_SESSION' THEN 60 WHEN 'REVIEW_PREVIEW' THEN 20 WHEN 'REVIEW_WRITE' THEN 10 ELSE 3000 END;
  span:=CASE sc WHEN 'START15' THEN interval '15 minutes' WHEN 'START24' THEN interval '24 hours' WHEN 'MUTATION' THEN interval '15 minutes' WHEN 'REVIEW_WRITE' THEN interval '15 minutes' ELSE interval '60 seconds' END;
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
  span:=CASE sc WHEN 'START15' THEN interval '15 minutes' WHEN 'START24' THEN interval '24 hours' WHEN 'MUTATION' THEN interval '15 minutes' WHEN 'REVIEW_WRITE' THEN interval '15 minutes' ELSE interval '60 seconds' END;
  SELECT array_agg(t ORDER BY t) INTO v FROM budograph_private.portal_rate_window w,LATERAL unnest(w.samples) t WHERE w.key_hash=k AND t>stamp-span;
  INSERT INTO budograph_private.portal_rate_window(key_hash,scope,samples,expires_at) VALUES(k,sc,array_append(coalesce(v,ARRAY[]::TIMESTAMPTZ[]),stamp),stamp+span)
   ON CONFLICT(key_hash) DO UPDATE SET samples=EXCLUDED.samples,expires_at=EXCLUDED.expires_at;
 END LOOP;
 RETURN jsonb_build_object('allowed',true,'retryAfter',0);
END $$;

CREATE OR REPLACE FUNCTION budograph_private.portal_tighten_event_expiry() RETURNS TRIGGER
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
   WHERE event_id=NEW.id AND id=r.id AND workflow IN ('DRAFT','PENDING','READY_FOR_CUTOVER') AND privacy_expires_at>ceiling;
  PERFORM 1 FROM public.portal_access WHERE event_id=NEW.id AND request_id=r.id AND kind='CODE' ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.portal_access WHERE event_id=NEW.id AND request_id=r.id AND kind='SESSION' ORDER BY id FOR UPDATE;
  UPDATE public.portal_access SET expires_at=least(expires_at,ceiling) WHERE event_id=NEW.id AND request_id=r.id AND expires_at>ceiling;
 END LOOP;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION budograph_private.portal_self(p_event UUID,p_hash TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a JSONB; r public.portal_registration; s public.portal_event_state;
BEGIN
 a:=budograph_private.portal_access_state(p_event,p_hash,FALSE);
 SELECT * INTO r FROM public.portal_registration WHERE event_id=p_event AND id=(a->>'requestId')::uuid;
 SELECT * INTO s FROM public.portal_event_state WHERE event_id=p_event;
 RETURN a||jsonb_build_object('lastDecision',r.last_decision,'canResubmit',r.workflow='CLOSED' AND r.last_decision='REJECTED' AND s.availability='OPEN' AND r.latest_revision<32
  AND s.registration_contract_id IS NOT NULL AND s.source_event_version=(SELECT version FROM public.event WHERE id=p_event)
  AND s.source_program_revision=(SELECT revision FROM public.seminar_program WHERE event_id=p_event));
END $$;
REVOKE ALL ON FUNCTION
 budograph_private.portal_bind_admission(),
 budograph_private.portal_review_candidate(UUID,UUID,UUID,BOOLEAN),
 budograph_private.portal_management_snapshot(UUID,TEXT),
 budograph_private.portal_management_detail(UUID,TEXT,UUID,INTEGER),
 budograph_private.portal_review_receipt(UUID,TEXT,UUID),
 budograph_private.portal_review_batch(UUID,TEXT,UUID,TEXT,TEXT,JSONB),
 budograph_private.portal_configure(UUID,TEXT,INTEGER,INTEGER,INTEGER,JSONB,JSONB,JSONB,UUID,TEXT)
 FROM PUBLIC,budograph_runtime,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION
 budograph_private.portal_configure(UUID,TEXT,INTEGER,INTEGER,INTEGER,JSONB,JSONB,JSONB,UUID,TEXT),
 budograph_private.portal_management_snapshot(UUID,TEXT),
 budograph_private.portal_management_detail(UUID,TEXT,UUID,INTEGER),
 budograph_private.portal_review_receipt(UUID,TEXT,UUID),
 budograph_private.portal_review_batch(UUID,TEXT,UUID,TEXT,TEXT,JSONB) TO budograph_runtime;
-- No legacy acknowledgements are synthesized. Existing unbound roots need attention.
-- No ACTIVE canonical person, attendance, Program, resource or publication writes.
