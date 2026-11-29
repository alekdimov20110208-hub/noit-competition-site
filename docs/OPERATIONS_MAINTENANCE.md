# Operational maintenance controls

Defaults preserve normal behavior. Set `BUDOGRAPH_MAINTENANCE=true` for a newly started process: all public paths/methods except exact GET/HEAD liveness/readiness return503 before authentication; both email delivery and cleanup are paused; reminders are not registered. No public bypass exists.

`EMAIL_DISPATCH_PAUSED=true` independently prevents worker and request-triggered dispatch/external send; durable enqueue remains available outside full maintenance. `EMAIL_CLEANUP_PAUSED=true` independently pauses scheduled cleanup. Full maintenance forces both pauses regardless of individual flags. Values must be true/false. These are process-lifetime controls; changing hosted values/restarting requires separate authorization.

Liveness retains its normal200 process check. Readiness retains its normal database check (200/503); in maintenance both health endpoints carry `x-budograph-maintenance: active`. A200 readiness means guarded paused startup is healthy, not that public traffic or workers are enabled. No auth/business smoke is permitted through a maintenance bypass. Paused online QA is limited to these operational endpoints and separately authorized private read-only DB witnesses; normal authenticated functional acceptance follows separately approved resumption.

Shutdown refuses new work through Fastify close, drains in-flight HTTP/email/reminder work before closing the pool. No new cleanup starts after a worker stop while dispatch is draining. Provider hard termination remains an interruption risk: do not infer quiescence until suspension/process termination and database/external-writer witnesses agree. These controls do not stop other processes or external executors.

Historical fd3977c lacks these controls; future suspension must stop that process before backup/migration. This corrected primary and Recovery19 retain strict completed19 startup and unchanged target/TLS/catalog guards. Never resume historical code as a working19 recovery route. No hosted setting, service or database is changed by this document.
