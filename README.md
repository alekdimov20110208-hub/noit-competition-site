# BudoGraph 2.0

## DP-03 · Local candidate for owner review

Aikido, Karate, Boxing and Brazilian Jiu-Jitsu use the same registration,
assignment, roster and private publication workflow. See the bilingual
[user guide](docs/USER_GUIDE.md). The local schema contract is v11 through
`0028_registration_profiles.sql`. Use the separate DP03_HUMAN_PASS_BG.md in
the sibling evidence directory for the disposable Windows demonstration.
It uses synthetic identities, local HTTPS and PostgreSQL 17 with outbound
email disabled. No hosted change is included. Earlier stages are recorded below.

## NOIT-03B2C1-R1 — verified synthetic registration, 2026-12-08

The built application now demonstrates actual Organizer sign-in, configuration,
explicit opening and trusted-link copy, then account-free participant code save,
D1 submission, PENDING status, private-code recovery, refresh and logout on local
HTTPS with real isolated PostgreSQL. Pause, closure, root revocation, offline and
lost-response handling have actual browser/DB evidence. This does not confirm
participation or create Program assignments, reservations or canonical persons.

The feature remains OFF by default and rejects production/hosted enablement.
Use only the reviewed isolated controller and invented details; see
[LOCAL_DEMO_GUIDE.md](C:/NOIT/budograph-noit-2027/NOIT-03B2C1-R1/LOCAL_DEMO_GUIDE.md).
The R1 report supplies the final acceptance matrix, build identity and cleanup.
The earlier C1 section below is immutable milestone history, superseded by R1.
D7 PENDING; AI-02B BLOCKED; real data, pilot and production remain blocked.
Historical 2025–2026 regulations require verification for 2026–2027.

## NOIT-03B2C1 — partial implementation, acceptance stopped (2026-12-07)

Participant registration source, migration0021/contractVersion4/target21, private
CODE/SESSION access and responsive BG/EN screens are implemented in this local
candidate. **This feature has not passed integrated HTTPS/browser acceptance.**
The approved terminal guard rule stopped Stage3 when Node called `dns.lookup`
while binding explicit `127.0.0.1`; the guard denied it. No browser launched.
The guard was not broadened after this denial. Owned processes and private
synthetic material were cleaned up. Nothing was committed, deployed or enabled
for real participants.

`BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED` defaults to `false`; production/hosted
enablement is rejected. Do not enable this incomplete candidate. The UI verification
script contains an explicit unfinished acceptance branch and is not a passing
browser harness. See [test evidence](docs/TEST_EVIDENCE.md) and
[limitations](docs/KNOWN_LIMITATIONS.md). The full stopped-task report is
[NOIT03B2C1_FINAL_REPORT.md](C:/NOIT/budograph-noit-2027/NOIT-03B2C1/NOIT03B2C1_FINAL_REPORT.md).

The 2025–2026 NOIT regulations remain historical requirements; applicability to
2026–2027 still requires verification. D7 remains PENDING; AI-02B remains BLOCKED.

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
