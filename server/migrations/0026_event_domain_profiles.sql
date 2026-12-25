-- SPDX-License-Identifier: GPL-3.0-only
-- Do not add columns to public.event. Its complete JSON representation is
-- part of the accepted participation, native validation and publication proofs.
CREATE TABLE public.event_domain_profile (
  event_id UUID PRIMARY KEY REFERENCES public.event(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  discipline_key TEXT NOT NULL CHECK (
    length(discipline_key) <= 64 AND discipline_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  profile_version INTEGER NOT NULL CHECK (profile_version > 0)
);

ALTER TABLE public.event_domain_profile ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_domain_profile FROM PUBLIC;
DO $$ DECLARE browser TEXT; BEGIN
  FOREACH browser IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=browser) THEN
      EXECUTE format('REVOKE ALL ON public.event_domain_profile FROM %I',browser);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT ON public.event_domain_profile TO budograph_runtime;
CREATE POLICY runtime_select ON public.event_domain_profile
  FOR SELECT TO budograph_runtime USING (true);
-- Only during creation, between Event and its first membership. Existing
-- general events and historical seminars cannot be classified retroactively.
CREATE POLICY runtime_insert ON public.event_domain_profile
  FOR INSERT TO budograph_runtime WITH CHECK (
    NOT EXISTS (SELECT 1 FROM public.event_member m WHERE m.event_id=event_domain_profile.event_id)
    AND NOT EXISTS (SELECT 1 FROM public.seminar_program p WHERE p.event_id=event_domain_profile.event_id)
  );
CREATE TRIGGER event_domain_profile_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON public.event_domain_profile FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_entry_mutation();

-- Defense in depth for the existing Aikido-only program writer. No binding
-- preserves the legacy path. Future engines need an explicit reviewed change.
CREATE POLICY event_profile_program_insert ON public.seminar_program
  AS RESTRICTIVE FOR INSERT TO budograph_runtime WITH CHECK (
    NOT EXISTS (SELECT 1 FROM public.event_domain_profile d
      WHERE d.event_id=seminar_program.event_id
        AND (d.discipline_key, d.profile_version) <> ('aikido', 1))
  );
CREATE POLICY event_profile_program_update ON public.seminar_program
  AS RESTRICTIVE FOR UPDATE TO budograph_runtime USING (true) WITH CHECK (
    NOT EXISTS (SELECT 1 FROM public.event_domain_profile d
      WHERE d.event_id=seminar_program.event_id
        AND (d.discipline_key, d.profile_version) <> ('aikido', 1))
  );
