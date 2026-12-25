-- SPDX-License-Identifier: GPL-3.0-only
-- DP-03 · extend the existing immutable intake documents. No backfill or new runtime grants.
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$ BEGIN
 IF current_user<>'budograph_migrator' OR session_user<>'postgres'
 OR current_database()<>'postgres' THEN
  RAISE EXCEPTION 'Verified isolated migrator identity required.';
 END IF;
END $$;

ALTER TABLE public.portal_event_state DROP CONSTRAINT portal_event_state_field_policy_check,
 ADD CONSTRAINT portal_event_state_field_policy_check CHECK(jsonb_typeof(field_policy)='object'
  AND field_policy ?& ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment']
  AND field_policy-ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment','sport']='{}'::jsonb
  AND jsonb_typeof(field_policy->'contactEmail')='boolean' AND jsonb_typeof(field_policy->'experienceText')='boolean'
  AND jsonb_typeof(field_policy->'preferredGroupId')='boolean' AND jsonb_typeof(field_policy->'personalEquipment')='boolean'
  AND (NOT field_policy?'sport' OR (jsonb_typeof(field_policy->'sport')='object' AND
   field_policy->'sport' @> '{"version":1,"profileVersion":1}'::jsonb)));

CREATE OR REPLACE FUNCTION public.portal_initial_declaration_valid(d JSONB) RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE v TEXT; k TEXT; item JSONB;
BEGIN
 IF jsonb_typeof(d)<>'object'
 OR NOT (d ?& ARRAY['displayName','clubId','blockId','adultAttestation','noticeVersion'])
 OR d-ARRAY['displayName','clubId','blockId','adultAttestation','noticeVersion','preferredGroupId','contactEmail','experienceText','personalEquipment','answers']<>'{}'::jsonb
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
 IF d?'answers' THEN
  item:=d->'answers';
  IF jsonb_typeof(item)<>'object' OR item-ARRAY['experience','rank','mode','interests']<>'{}'::jsonb
   OR (item?'experience' AND item->>'experience' NOT IN ('beginner','regular','advanced'))
   OR (item?'mode' AND item->>'mode' NOT IN ('gi','no-gi','either'))
   OR item<>jsonb_strip_nulls(item) THEN RETURN FALSE; END IF;
  IF item?'rank' AND (jsonb_typeof(item->'rank')<>'string' OR length(item->>'rank') NOT BETWEEN 1 AND 32
    OR btrim(item->>'rank')<>item->>'rank' OR normalize(item->>'rank',NFC)<>item->>'rank'
    OR item->>'rank' ~ '[[:cntrl:]]' OR item->>'rank' ~ U&'[\007F-\009F]') THEN RETURN FALSE; END IF;
  IF item?'interests' THEN
   IF jsonb_typeof(item->'interests')<>'array' THEN RETURN FALSE; END IF;
   IF jsonb_array_length(item->'interests') NOT BETWEEN 1 AND 6 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(item->'interests') x WHERE jsonb_typeof(x)<>'string' OR x#>>'{}' !~ '^[a-z-]{1,32}$')
    OR (SELECT count(DISTINCT value) FROM jsonb_array_elements(item->'interests'))<>jsonb_array_length(item->'interests') THEN RETURN FALSE; END IF;
  END IF;
 END IF;
 RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION budograph_private.portal_configuration_check(p_event UUID,p_config JSONB,p_info JSONB,p_display JSONB) RETURNS VOID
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
  OR (p_config->'fieldPolicy')-ARRAY['sport','contactEmail','experienceText','preferredGroupId','personalEquipment']<>'{}'::jsonb THEN
  PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
 END IF;
 FOREACH k IN ARRAY ARRAY['contactEmail','experienceText','preferredGroupId','personalEquipment'] LOOP
  IF jsonb_typeof(p_config->'fieldPolicy'->k) IS DISTINCT FROM 'boolean' THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 END LOOP;
 IF p_config->'disciplineKey'<>'null'::jsonb AND (jsonb_typeof(p_config->'disciplineKey') IS DISTINCT FROM 'string'
  OR length(p_config->>'disciplineKey')>64 OR p_config->>'disciplineKey' !~ '^[a-z0-9]+(-[a-z0-9]+)*$') THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
 -- A new contract cannot silently strand requests, even in MANUAL.
 item:=p_config#>'{fieldPolicy,sport}';
 IF item IS NOT NULL OR EXISTS (SELECT FROM public.portal_event_state WHERE event_id=p_event AND field_policy?'sport') THEN
  IF EXISTS(SELECT FROM public.portal_event_state WHERE event_id=p_event AND availability<>'CLOSED')
   OR EXISTS(SELECT FROM public.portal_registration WHERE event_id=p_event) THEN
   PERFORM budograph_private.portal_fail('CONTRACT_LOCKED',409);
  END IF;
 END IF;
 IF item IS NOT NULL THEN
  IF NOT EXISTS (SELECT FROM public.event_domain_profile WHERE event_id=p_event AND profile_version=1
    AND discipline_key=p_config->>'disciplineKey' AND discipline_key IN ('aikido','boxing','karate','bjj'))
   OR NOT (p_config->'fieldPolicy' @> '{"contactEmail":false,"experienceText":false,"personalEquipment":false}'::jsonb)
   OR jsonb_typeof(item)<>'object' OR item-ARRAY['version','profileVersion','experience','rank','mode','interests','options']<>'{}'::jsonb
   OR NOT (item @> '{"version":1,"profileVersion":1}'::jsonb)
   OR jsonb_typeof(item->'options') IS DISTINCT FROM 'array'
   OR (p_config->>'disciplineKey'<>'bjj' AND item->>'mode'<>'off')
   OR (p_config->>'disciplineKey'='boxing' AND item->>'rank'<>'off')
   OR (item->>'mode'<>'off' AND EXISTS (SELECT FROM jsonb_array_elements(doc->'groups') gr WHERE coalesce(gr->>'mode','') NOT IN ('gi','no-gi'))) THEN
   PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400);
  END IF;
  FOREACH k IN ARRAY ARRAY['experience','rank','mode','interests'] LOOP
   IF coalesce(item->>k,'') NOT IN ('off','optional','required') THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
  END LOOP;
  IF jsonb_array_length(item->'options') NOT BETWEEN 1 AND 6
   OR item->'options' IS DISTINCT FROM (SELECT jsonb_agg(kind ORDER BY kind COLLATE "C")
    FROM (SELECT DISTINCT x->>'practiceType' AS kind FROM jsonb_array_elements(doc->'sessions') x) offered) THEN
   PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400);
  END IF;
 ELSIF p_config->>'disciplineKey' IN ('karate','boxing','bjj') THEN
  PERFORM budograph_private.portal_fail('UNSUPPORTED_CONFIGURATION',400);
 END IF;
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

CREATE OR REPLACE FUNCTION budograph_private.portal_review_candidate(p_event UUID,p_request UUID,p_group UUID,p_distinct BOOLEAN) RETURNS JSONB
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
  AND x.value->'compositionConfirmed'='true'::jsonb AND club.value->>'confirmation'='confirmed'
  AND (coalesce(v.declaration#>>'{answers,mode}','either')='either' OR x.value->>'mode'=v.declaration#>>'{answers,mode}');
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

-- Executes inside existing definer commands after receipt recovery. Also covers corrections.
CREATE FUNCTION budograph_private.portal_answer_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE policy JSONB; answers JSONB; k TEXT;
BEGIN
 IF NEW.kind='WITHDRAWAL' THEN RETURN NEW; END IF;
 SELECT field_policy->'sport' INTO policy FROM public.portal_event_state WHERE event_id=NEW.event_id;
 answers:=NEW.declaration->'answers';
 IF policy IS NULL THEN
  IF answers IS NOT NULL THEN PERFORM budograph_private.portal_fail('INVALID_INPUT',400); END IF;
  RETURN NEW;
 END IF;
 IF answers IS NULL OR NOT public.portal_initial_declaration_valid(NEW.declaration) THEN
  PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
 END IF;
 FOREACH k IN ARRAY ARRAY['experience','rank','mode','interests'] LOOP
  IF (policy->>k='required' AND NOT answers?k) OR (policy->>k='off' AND answers?k) THEN
   PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
  END IF;
 END LOOP;
 IF answers?'interests' AND NOT ((policy->'options') @> (answers->'interests')) THEN
  PERFORM budograph_private.portal_fail('INVALID_INPUT',400);
 END IF;
 IF answers->>'mode' IN ('gi','no-gi') AND NOT EXISTS(
  SELECT FROM public.seminar_program p, jsonb_array_elements(p.document->'groups') g
  WHERE p.event_id=NEW.event_id AND g->>'mode'=answers->>'mode' AND g->>'clubId'=NEW.declaration->>'clubId'
   AND (NEW.declaration->>'preferredGroupId' IS NULL OR g->>'id'=NEW.declaration->>'preferredGroupId')) THEN
  PERFORM budograph_private.portal_fail('INCOMPATIBLE_GROUP',400);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER portal_answer_guard BEFORE INSERT ON public.portal_registration_revision
 FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_answer_guard();

CREATE FUNCTION budograph_private.portal_assignment_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE requested TEXT;
BEGIN
 IF NEW.status='ACTIVE' THEN
  SELECT declaration#>>'{answers,mode}' INTO requested FROM public.portal_registration_revision
   WHERE event_id=NEW.event_id AND request_id=NEW.accepted_request_id AND revision=NEW.accepted_revision;
  IF requested IN ('gi','no-gi') AND NOT EXISTS(
   SELECT FROM public.seminar_program p, jsonb_array_elements(p.document->'groups') g
   WHERE p.event_id=NEW.event_id AND g->>'id'=NEW.group_id::text AND g->>'mode'=requested) THEN
   PERFORM budograph_private.portal_fail('INCOMPATIBLE_GROUP',409);
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER portal_assignment_guard BEFORE INSERT OR UPDATE ON public.portal_person
 FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_assignment_guard();

-- During manual review allow capacity, supply and booking repairs without
-- replacing the registration contract. All prior review stamps become stale.
CREATE FUNCTION budograph_private.portal_manual_resources() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state public.portal_event_state;
BEGIN
 SELECT * INTO state FROM public.portal_event_state WHERE event_id=OLD.event_id;
 IF state.attendance_mode IS DISTINCT FROM 'MANUAL' OR NOT state.field_policy?'sport'
   OR NOT EXISTS(SELECT FROM public.portal_registration WHERE event_id=OLD.event_id)
   OR EXISTS(SELECT FROM public.portal_person WHERE event_id=OLD.event_id) THEN RETURN NEW; END IF;
 IF OLD.event_id<>NEW.event_id OR NEW.revision<>OLD.revision+1 OR OLD.revision<>state.source_program_revision
   OR OLD.document-ARRAY['equipmentPools','zones','sessions'] IS DISTINCT FROM NEW.document-ARRAY['equipmentPools','zones','sessions']
   OR (SELECT jsonb_agg(x-'equipment' ORDER BY ord) FROM jsonb_array_elements(OLD.document->'sessions') WITH ORDINALITY AS a(x,ord))
   IS DISTINCT FROM (SELECT jsonb_agg(x-'equipment' ORDER BY ord) FROM jsonb_array_elements(NEW.document->'sessions') WITH ORDINALITY AS a(x,ord))
   OR (SELECT jsonb_agg(x-'configuredCapacity' ORDER BY ord) FROM jsonb_array_elements(OLD.document->'zones') WITH ORDINALITY AS a(x,ord))
   IS DISTINCT FROM (SELECT jsonb_agg(x-'configuredCapacity' ORDER BY ord) FROM jsonb_array_elements(NEW.document->'zones') WITH ORDINALITY AS a(x,ord))
 THEN PERFORM budograph_private.portal_fail('CONTRACT_LOCKED',409); END IF;
 UPDATE public.portal_event_state SET source_program_revision=NEW.revision WHERE event_id=OLD.event_id;
 RETURN NEW;
END $$;
CREATE TRIGGER portal_manual_resources AFTER UPDATE ON public.seminar_program
 FOR EACH ROW EXECUTE FUNCTION budograph_private.portal_manual_resources();

REVOKE ALL ON FUNCTION budograph_private.portal_answer_guard(),budograph_private.portal_assignment_guard(),
 budograph_private.portal_manual_resources() FROM PUBLIC,anon,authenticated,service_role,budograph_runtime;
