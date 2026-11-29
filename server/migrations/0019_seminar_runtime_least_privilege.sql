-- The application has no program/response deletion or task-link editing API.
-- Keep only the SQL capabilities exercised by the authorized commands.
REVOKE DELETE ON public.seminar_program,public.seminar_response FROM budograph_runtime;
REVOKE UPDATE ON public.seminar_task_link FROM budograph_runtime;
