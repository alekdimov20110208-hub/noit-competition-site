# BudoGraph 2.0

Unpublished local publication-compatibility candidate. The accepted product,
visual design, domain logic, contextual help and localization are preserved.

## Setup and verification

Use Node 24.16.0 and pnpm 11.9.0. Install dependencies with
`pnpm install --frozen-lockfile --prod=false`, then run `pnpm production:build`.
For source-only extraction builds, keep `SOURCE_DISTRIBUTION.json` and
`SOURCE_FILES.sha256` with the source. They mark an unpublished candidate and
verify its bytes; they do not identify a future published Git commit.

Run `pnpm typecheck`, `pnpm server:typecheck`, `pnpm test`, `pnpm server:test`
and `pnpm lint` for verification. The known inherited failures/skips/lint findings
remain documented and are not converted into successful checks.

The deployment server is `pnpm production:start`. Production needs an explicit
verified PostgreSQL identity, complete 19-schema and catalog, a trusted database
TLS CA, least-privilege runtime credentials, HTTPS same-origin authentication,
and independent operational secrets. See [production compatibility](docs/PRODUCTION_COMPATIBILITY.md)
and the placeholder-only [server environment example](server/.env.example).
Never use owner/migrator credentials for the runtime application.

Migrations are separate: `pnpm production:migrate --fresh` for an approved empty
application database, or `pnpm production:migrate --upgrade` for a verified
existing 16/17/18/19 state. `pnpm production:verify` is read-only schema/catalog
verification. These commands do not authorize a hosted operation. No automatic
migration is performed at startup or deployment.

`pnpm dev` is the Vite frontend development command. `pnpm server:dev` is the
backend development command; local configuration must be created privately from
the example. `pnpm server:provision` is explicitly DEVELOPMENT ONLY; synthetic
credentials come from private operator input, never this archive.

Local-only PS01 launchers and private QA infrastructure are in the separate
internal review package, not this deployable source distribution. The protected
accepted PS01.1 workspace remains the persistent competition fallback.

## Product and licensing

[User guide](docs/USER_GUIDE.md), [Seminar API](PS01_API.md),
[Seminar architecture](PS01_ARCHITECTURE.md),
[known limitations](docs/KNOWN_LIMITATIONS.md) and
[third-party notices](docs/THIRD_PARTY_NOTICES.md).

Source is GPL-3.0-only; retain [LICENSE](LICENSE) and the dependency/asset notices.
The supplied NOIT rules concern 2025–2026; verify requirements for the actual
competition year. Educational walkthroughs remain deferred.
