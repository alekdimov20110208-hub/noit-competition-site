# BudoGraph PUB01.1 recovery-only source candidate

Derived from fd3977c13c5cb61ac87748a841fdb4032ba49cbf. Never publish this
as primary BudoGraph 2.0. Supports only the reviewed complete 19-schema;
16/17/18 and unknown/drifted histories fail closed. Ordinary historical UI and
workflows are retained. Mutations of seminar events are refused with HTTP409;
seminar rows are retained. No database downgrade or schema mutation at startup.

Verified toolchain: Node24.16.0, pnpm11.9.0. Install with the frozen lockfile,
then `pnpm production:build`, `pnpm production:check`, `pnpm production:start`.
The source hash manifest permits a clean build without Git and labels provenance
as unpublished. Production TLS, identity, runtime-role, same-origin auth and
email/worker configuration requirements remain enforced. Supply private settings
through an authorized environment; never put secrets in this archive.

Only the three production commands above are supported in this recovery package.
Retained historical documentation describes its original checkpoint, not a current
upgrade or hosted execution procedure. Read the internal PUB01.1 recovery matrix
and publication runbook first. Hosted recovery/deployment requires separate owner
authorization. Preserve GPL-3.0-only and THIRD_PARTY_NOTICES.
