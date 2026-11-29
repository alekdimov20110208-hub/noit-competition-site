-- Existing task-clear and event-edit commands must preserve seminar integrity.
-- These guards also cover future callers, without mutating task statuses.
CREATE FUNCTION public.guard_seminar_task_removal() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND (
  EXISTS(SELECT 1 FROM public.seminar_task_link l WHERE l.event_id=NEW.event_id AND l.task_id=NEW.id)
  OR EXISTS(SELECT 1 FROM public.seminar_program p,
    LATERAL jsonb_array_elements(p.document->'taskEdges') e
    WHERE p.event_id=NEW.event_id AND (e->>'prerequisiteTaskId'=NEW.id::text OR e->>'dependentTaskId'=NEW.id::text))
 ) THEN RAISE EXCEPTION 'Seminar task relationship requires explicit removal first.' USING ERRCODE='P0017'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER seminar_task_removal_guard BEFORE UPDATE OF deleted_at ON public.task
 FOR EACH ROW EXECUTE FUNCTION public.guard_seminar_task_removal();

CREATE FUNCTION public.guard_seminar_event_dates() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE program JSONB; outside BOOLEAN;
BEGIN
 IF NEW.start_date=OLD.start_date AND NEW.end_date=OLD.end_date AND NEW.timezone=OLD.timezone THEN RETURN NEW; END IF;
 SELECT document INTO program FROM public.seminar_program WHERE event_id=NEW.id;
 IF program IS NULL THEN RETURN NEW; END IF;
 IF NEW.end_date-NEW.start_date>=100 THEN RAISE EXCEPTION 'Seminar date limit exceeded.' USING ERRCODE='P0017'; END IF;
 IF NEW.timezone<>OLD.timezone AND (jsonb_array_length(program->'sessions')>0
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(program->'instructors') x WHERE jsonb_array_length(x->'availability')>0)
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(program->'zones') x WHERE jsonb_array_length(x->'availability')>0))
 THEN RAISE EXCEPTION 'Review and remove local schedule intervals before changing timezone.' USING ERRCODE='P0017'; END IF;
 WITH windows AS (
  SELECT x->>'startLocal' AS start_at,x->>'endLocal' AS end_at FROM jsonb_array_elements(program->'sessions') x
  UNION ALL SELECT a->>'startLocal',a->>'endLocal' FROM jsonb_array_elements(program->'instructors') x,LATERAL jsonb_array_elements(x->'availability') a
  UNION ALL SELECT a->>'startLocal',a->>'endLocal' FROM jsonb_array_elements(program->'zones') x,LATERAL jsonb_array_elements(x->'availability') a
 ) SELECT EXISTS(SELECT 1 FROM windows WHERE left(start_at,10)::date<NEW.start_date
   OR (left(end_at,10)::date - CASE WHEN substring(end_at,12,5)='00:00' THEN 1 ELSE 0 END)>NEW.end_date) INTO outside;
 IF outside THEN RAISE EXCEPTION 'Seminar intervals must remain within event dates.' USING ERRCODE='P0017'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER seminar_event_dates_guard BEFORE UPDATE OF start_date,end_date,timezone ON public.event
 FOR EACH ROW EXECUTE FUNCTION public.guard_seminar_event_dates();
REVOKE ALL ON FUNCTION public.guard_seminar_task_removal(),public.guard_seminar_event_dates() FROM PUBLIC;
