-- PS01 additive, bounded event aggregate. No existing event is reclassified.
CREATE TABLE public.seminar_program (
 event_id UUID PRIMARY KEY REFERENCES public.event(id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 2147483646),
 document JSONB NOT NULL CHECK(jsonb_typeof(document)='object' AND octet_length(document::text)<=1048576),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public.seminar_response (
 id UUID PRIMARY KEY,
 event_id UUID NOT NULL REFERENCES public.seminar_program(event_id) ON DELETE RESTRICT,
 actor_member_id UUID NOT NULL,
 base_revision INTEGER NOT NULL CHECK(base_revision>0),
 source_digest TEXT NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
 snapshot JSONB NOT NULL CHECK(octet_length(snapshot::text)<=1048576),
 change JSONB NOT NULL CHECK(jsonb_typeof(change)='object'),
 journal JSONB NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(journal)='array' AND jsonb_array_length(journal)<=128),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(event_id,id),
 FOREIGN KEY(event_id,actor_member_id) REFERENCES public.event_member(event_id,id) ON DELETE RESTRICT
);
CREATE INDEX seminar_response_event ON public.seminar_response(event_id,created_at,id);
CREATE TABLE public.seminar_task_link (
 event_id UUID NOT NULL REFERENCES public.seminar_program(event_id) ON DELETE RESTRICT,
 session_id UUID NOT NULL,
 task_id UUID NOT NULL,
 PRIMARY KEY(event_id,session_id,task_id),
 FOREIGN KEY(event_id,task_id) REFERENCES public.task(event_id,id) ON DELETE RESTRICT
);
CREATE TABLE public.seminar_decision (
 id UUID PRIMARY KEY,
 event_id UUID NOT NULL REFERENCES public.seminar_program(event_id) ON DELETE RESTRICT,
 actor_member_id UUID NOT NULL,
 response_id UUID,
 action TEXT NOT NULL CHECK(length(action) BETWEEN 1 AND 60),
 evidence JSONB NOT NULL CHECK(jsonb_typeof(evidence)='object' AND octet_length(evidence::text)<=1048576),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(event_id,actor_member_id) REFERENCES public.event_member(event_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(event_id,response_id) REFERENCES public.seminar_response(event_id,id) ON DELETE RESTRICT
);
CREATE INDEX seminar_decision_event ON public.seminar_decision(event_id,created_at,id);
CREATE TRIGGER seminar_decision_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
 ON public.seminar_decision FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation();
CREATE TABLE public.seminar_receipt (
 event_id UUID NOT NULL REFERENCES public.seminar_program(event_id) ON DELETE RESTRICT,
 actor_member_id UUID NOT NULL,
 operation_key TEXT NOT NULL CHECK(operation_key ~ '^[A-Za-z0-9._-]{1,64}$'),
 fingerprint TEXT NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
 response_id UUID NOT NULL,
 result JSONB NOT NULL CHECK(jsonb_typeof(result)='object'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(event_id,actor_member_id,operation_key),
 FOREIGN KEY(event_id,actor_member_id) REFERENCES public.event_member(event_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(event_id,response_id) REFERENCES public.seminar_response(event_id,id) ON DELETE RESTRICT
);
CREATE TRIGGER seminar_receipt_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
 ON public.seminar_receipt FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation();
DO $$ DECLARE tab TEXT; browser TEXT; BEGIN
 FOREACH tab IN ARRAY ARRAY['seminar_program','seminar_response','seminar_task_link','seminar_decision','seminar_receipt'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',tab);
  FOREACH browser IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=browser) THEN EXECUTE format('REVOKE ALL ON public.%I FROM %I',tab,browser); END IF;
  END LOOP;
  EXECUTE format('GRANT SELECT,INSERT ON public.%I TO budograph_runtime',tab);
  EXECUTE format('CREATE POLICY runtime_select ON public.%I FOR SELECT TO budograph_runtime USING(true)',tab);
  EXECUTE format('CREATE POLICY runtime_insert ON public.%I FOR INSERT TO budograph_runtime WITH CHECK(true)',tab);
 END LOOP;
 FOREACH tab IN ARRAY ARRAY['seminar_program','seminar_response','seminar_task_link'] LOOP
  EXECUTE format('GRANT UPDATE,DELETE ON public.%I TO budograph_runtime',tab);
  EXECUTE format('CREATE POLICY runtime_update ON public.%I FOR UPDATE TO budograph_runtime USING(true) WITH CHECK(true)',tab);
  EXECUTE format('CREATE POLICY runtime_delete ON public.%I FOR DELETE TO budograph_runtime USING(true)',tab);
 END LOOP;
END $$;
