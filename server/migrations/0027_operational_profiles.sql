-- Extend only the two restrictive checks from 0026. Preserve unbound programs.
-- No data change, new grants or changes to participant policies.
ALTER POLICY event_profile_program_insert ON public.seminar_program
  WITH CHECK (
    NOT EXISTS (SELECT 1 FROM public.event_domain_profile d
      WHERE d.event_id=seminar_program.event_id
        AND (d.profile_version <> 1 OR d.discipline_key NOT IN ('aikido','karate','boxing','bjj')))
  );
ALTER POLICY event_profile_program_update ON public.seminar_program
  WITH CHECK (
    NOT EXISTS (SELECT 1 FROM public.event_domain_profile d
      WHERE d.event_id=seminar_program.event_id
        AND (d.profile_version <> 1 OR d.discipline_key NOT IN ('aikido','karate','boxing','bjj')))
  );
