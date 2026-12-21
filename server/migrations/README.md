# SQL migrations

## Current R1 synthetic acceptance — 2026-12-08

The current distribution remains contractVersion4/target21. R1 changes no SQL,
canonical catalogs, runner or schema verifier. The approved old20 SQL/ten catalog
anchors remain byte-preserved. Newly executed native tests cover capacity200,
rate keys10000/cleanup32, every narrow entry ACL, helper denial, corruption
rollback, same-key commit uncertainty and actual lock-order races. Actual built
HTTPS/BetterAuth registration now has integrated browser evidence. Schema checks
and browser checks remain distinct; neither establishes production readiness.
Final R1 documentation precedes the final accepted supported build, so the
independent current-source fingerprint must equal release.json without historical
README substitution. See the R1 evidence for actual hashes and native execution.
The stopped C1 section below describes its original historical milestone.

## Current partial candidate — NOIT-03B2C1 (2026-12-07)

The current Next distribution is contractVersion4 with exactly0001–0021,
catalog-0021-production.json/catalog-0021-staging.json, and exact16–21 upgrade
prefixes. Explicit historical v2/19 and v3/20 directories retain their contracts.
All accepted0001–0020 SQL bytes and ten historical catalog files remain pinned.
Do not run a hosted migration or a persistent-development migration from this task.

0021 adds `portal_access`, immutable `portal_control_command` and private
`portal_rate_window`, approved display/source metadata and privacy deadlines.
Runtime has only eleven narrow SECURITY DEFINER entry points with fixed
`pg_catalog,pg_temp` search paths; direct new-table access is not granted.
The existing0020 tables retain their SELECT-only runtime grants and constraints.
An internal Event trigger only tightens previously issued expiry ceilings when
the Event deadline moves earlier; later edits cannot resurrect expired access.
It does not change Program counts or attendance.

Source native fresh/repeat and16/17/18/19/20 continuation passed. Native emitted
20→21, invalid-prefix refusals and real post-DDL/pre-history rollback passed.
The isolated host applied emitted fresh21 and verified source/emitted startup
schema21 before its listener failed the guard gate. **Integrated application
acceptance stopped; schema verification alone does not establish feature readiness.**
Historical notes below describe their original milestones.

## Current local candidate — NOIT-03B2B (2026-12-07)

This unpublished Next candidate uses contractVersion3, exactly0001–0020.
Historical explicit v2 fixture directories still require exactly0001–0019.
Both validate immutable first19 SQL bytes and the eight old catalogs; v3 adds
catalog-0020-production.json/catalog-0020-staging.json and retains0019 references
to the old unversioned19 pair. Exact16/17/18/19/20 prefixes are upgrade inputs,
but only complete20 is compatible with current startup verification.

0020_participant_portal_intake.sql adds four opt-in intake storage tables only:
portal_event_state, portal_registration, portal_registration_revision and
portal_command. No old Event config/backfill, person/access/publication, runtime
writer, authentication/API/UI, membership or count activation is included.
Ownership is budograph_migrator, RLS is enabled, runtime is SELECT-only and
browser/PUBLIC access is revoked. MANUAL attendance, root200/revision32 bounds,
immutable history and receipt/event serialization are structural contracts;
future runtime writers require the full approved admission/authorization envelope.

Current existing build entry: scripts/production-build.mjs. It copies exact SQL,
manifest and catalog bytes to server/dist/migrations (31 files) and runs the
emitted contract checker. Current migration modes are native fresh/upgrade;
upgrade validates an exact historical prefix/catalog before pending SQL, and
repeat20 is0/20. These names document behavior, not permission to execute a CLI.
Production's consumed D2 attempts remain protected. See
[production compatibility](../../docs/PRODUCTION_COMPATIBILITY.md) and the external
NOIT-03B2B final report/evidence for exact commands, results and remaining gates.

B2B uses only separately authorized new synthetic PG17.12 clusters, witnessed
loopback identity, private verified TLS/SCRAM and restricted roles. Its opt-in
participant-portal-persistence.integration.test.ts requires an explicit owned
NOIT03B2B_PROFILE and never silently skips. It starts no app/worker or hosted
connection. D2/D3/D7 remain PENDING and AI-02B BLOCKED.

## Historical documentation below — examples are not current execution steps

The following retained material records earlier stages. In particular its
db:migrate/auth-generation/integration package examples and statement that builds
do not copy SQL are historical. Current builds do copy SQL as described above;
the current manifest is v3/20, not the original consumed D2 inventory. Do not run
these historical examples or infer present source-package/operator compatibility.

## D2 production baseline — 2026-10-30

Production already contains **0001–0016**. Its migration and independent
verification attempts are consumed. **Do not run the migration CLI against
Production again.** The historical CLI examples below are not D2 release steps.
`production-manifest.json` pins all original R2 file bytes to the consumed
verification input; startup only SELECTs history and rejects any mismatch.
0014/0015/0016 are copied unchanged from the approved R2 local baseline.
In particular, 0014 requires the approved creator/session/database identities
and preserves inherited PUBLIC TEMP; do not rewrite it for another environment.

## 0006 — Optional Task due time

`0006_task_deadline_time.sql` is additive and immutable. It adds nullable
`public.task.deadline_time TIME(0) WITHOUT TIME ZONE`, with minute-level values
below `24:00`, and no default/backfill. Existing required DATE values remain intact.
Apply with the reviewed runner before starting the updated Task/Change backend;
an unchanged repeat applies zero migrations. UI/API expose HH:mm or null in the
existing Event timezone. Date-based urgency/order are unchanged. There is no
reminder, notification or calendar subsystem. Historical SQL must remain unchanged.

P1A created the migration runner and `public.schema_migrations` metadata boundary.
The current set contains the original two reviewed P1B migrations, P2C/P3A and P3B
additions, and optional Task due time in 0006.

P3B adds immutable `0005_change_response.sql`: six nullable columns on Change
for one current Decision with scoped author/finite server provenance and optional
Response/Plan B text. Bounds and all-or-none Decision constraints supplement the
existing RLS boundary. Existing rows, owners, versions, timestamps and links are
preserved. No Task mutation, new table or unrelated schema change.

P3A adds immutable `0004_event_changes.sql`: Event-scoped Change records and
explicit many-to-many Task links, bounded text, composite creator/owner/Task FKs,
unique links, Event/time and inverse Task indexes, and RLS without browser policies.
The backend validates active membership and canonical Task sets transactionally.
Previous migrations remain unchanged. No Task deadline or responsibility schema changes.

P2C adds immutable `0003_event_invitations.sql`: Event invitations with only hashed
bearer tokens, finite expiry/state timestamps, scoped Event/User membership FKs,
unique hashes, pending Event/email indexing and RLS without browser policies. Applied
0001/0002 remain unchanged. Run the migration CLI explicitly, then run it again to
verify the already-applied result. No migration resets or drops development data.

| File                          | Source and scope                                                                                                                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_better_auth_core.sql`   | Exact auth SQL generated by official `auth@1.7.7` from locally installed `better-auth@1.7.7` runtime configuration; User/Session/Account/Verification and configured `user.active`.                            |
| `0002_budograph_core.sql`     | BudoGraph Event/EventMember/Task/ActivityEntry schema, scoped constraints/indexes, timezone validation, a narrow append-only history guard, and RLS without public policies on the eight auth/business tables. |
| `0003_event_invitations.sql`  | P2C Event invitations, hash-only tokens, expiry/acceptance/revocation constraints and scoped accepted membership; RLS without browser policies.                                                                |
| `0004_event_changes.sql`      | P3A Event Changes and explicit affected Task links; scoped creator/owner/Task FKs, bounds, unique links, indexes and RLS without browser policies.                                                             |
| `0005_change_response.sql`    | P3B current Decision, Response and Plan B within Change; bounded optional text, complete finite Decision provenance and same-Event author FK.                                                                  |
| `0006_task_deadline_time.sql` | Nullable Event-local Task TIME(0), minute-level constraint, unchanged required deadline DATE and no default/backfill.                                                                                          |

Run `pnpm db:migrate` from the repository root after configuring the untracked
`server/.env` using `server/.env.example`. The source and compiled CLI both read
this directory; the build does not copy SQL into its output.

Migrations use names such as `0001_description.sql`, with four digits
from `0001` through `9999` and lowercase snake_case descriptions. Regular UTF-8
SQL files only; invalid SQL filenames, symlinks and duplicate versions fail the
run. Non-SQL files such as this README are ignored. Versions sort numerically
because all versions have four digits; new versions must follow applied history.

The runner uses one checked-out PostgreSQL client and holds a fixed session
advisory lock across history validation and all migrations. Concurrent runners
wait for this same lock. It records version, full filename, SHA-256 checksum of
the exact file bytes and a database-generated `applied_at` timestamp. Every
previously applied file must still exist with the same filename and checksum
before any pending migration starts. Editing even whitespace or line endings
changes the checksum. Fix schema changes with a new migration; do not edit or
delete applied files or reset metadata to bypass validation.
SQL files are byte-preserved by `.gitattributes` (`-text`); Git must not normalize
their line endings. Never run a formatter or encoding conversion on these files.

Each file and its parameterized metadata insert run in a separate transaction.
A failure rolls back that file and stops the run; earlier committed migrations
remain applied. SQL must support a PostgreSQL transaction. Migration files are
reviewed repository code: do not include `BEGIN`, `COMMIT`, `ROLLBACK`, advisory
lock changes or writes to `schema_migrations`. Operations such as `CREATE INDEX
CONCURRENTLY` are not supported by this transaction runner. There are no
automatic down migrations or SQL parsing/rewrite features. Destructive database
changes require separate user approval before execution.

## Better Auth generation provenance

Current official Better Auth documentation was consulted for the installed
**1.7.7** release, including [PostgreSQL integration](https://better-auth.com/docs/adapters/postgresql)
and [schema generation](https://better-auth.com/docs/concepts/cli).
The exact-version `auth@1.7.7` official CLI generated PostgreSQL SQL from a config
that imported the locally installed runtime `createAuth` with the existing `pg`
Pool. The initial generation command was:

```sh
pnpm dlx auth@1.7.7 generate --config tmp/auth-generation.ts --output tmp/better-auth-1.7.7.sql --yes
```

Generated SQL SHA-256 before adding migration provenance comments:
`1ff812a96bd306d7124d1d5a3e74b20d7ae5c04e2948bab0d8614e768641d670`.
The statements were preserved without manual auth-table recreation or type
rewrites; the tool natively emitted TIMESTAMPTZ. The migration includes the
configured `active` additional field. `defaultValue: true` is applied by Better
Auth; the generated User column has no database DEFAULT and raw fixture inserts
must explicitly provide it. Auth-specific cascades/types follow the generator.
The runner's applied-file checksum includes provenance comments and is distinct
from the raw generated-output digest.

The checked-in reproduction config is `server/scripts/auth-schema-config.ts`;
the guarded wrapper is `server/scripts/generate-auth-schema.ts`. From the root:

```sh
pnpm server:auth-schema
```

It runs the pinned official CLI with a new ignored output path for each
invocation, `tmp/better-auth-1.7.7-<random-uuid>.sql`, and checks that a reported
generated file is nonempty. It prints that review path only after verifying the
file. An up-to-date schema with no SQL output is reported explicitly, without
mistaking an earlier output for a new generation. It suppresses potentially
sensitive generator diagnostics and loads local values without printing
credentials. Kysely-backed generation introspects the configured
database: use an approved empty/disposable database when reproducing a complete
initial schema; an already-migrated database may emit no pending SQL. Never
overwrite an applied migration with later generator output. Temporary generator
config/output are not committed. No `auth migrate` or unmanaged runtime migration
is used; reviewed persistent changes always use this repository runner.

## Schema and access guardrails

Business UUIDs are generated by trusted server `crypto.randomUUID()` without
extensions. Event start/end and task deadline are finite DATE calendar values;
audit/auth/activity timestamps are real TIMESTAMPTZ instants. Event timezone
validation uses PostgreSQL's installed timezone catalog, excluding POSIX/right
and localtime/posixrules names. Use IANA identifiers such as `Europe/Sofia` or
`UTC`. Title/name/role/version/date checks, same-Event membership composite FKs,
acceptance pairing/current-assignee checks, and actor User/member consistency are
stored constraints. Business FKs restrict deletion to preserve history.

One statement trigger rejects ActivityEntry UPDATE, DELETE, and TRUNCATE with
SQLSTATE `55000`. This is a narrow immutability guard, not event sourcing or
automatic business commands. Future services still need owner/active-organizer
consistency, active-assignee/deactivation safeguards, scoped target validation,
atomic version checks, and business/history transactions.

RLS is enabled with no public policies for direct Supabase API denial. The trusted
backend connection requires owner/bypass capability with separately reviewed
privileges. RLS does not replace authenticated Event-scoped server authorization;
dedicated least-privilege deployment grants remain a documented limitation.

## Verification boundary

The migration runner's offline tests use temporary files and explicit protocol
doubles; discovery, checksums, history validation, failure rollback, locking and
cleanup results are not PostgreSQL-engine evidence.

`pnpm server:test:integration` requires `RUN_DATABASE_INTEGRATION=1`, refuses
production mode, and requires migrations already applied by the explicit CLI.
It checks actual schema/history/checksums and exercises constraints in disposable
fixture transactions, using savepoints and final rollback without resetting or
dropping tables. Separate real auth verification creates/logs out only its own
sessions; it does not import demo business data. Exact executed results are in
[test evidence](../../docs/TEST_EVIDENCE.md).

`0007_task_reminders_notifications.sql`: additive Task reminder configuration and typed personal notification/read persistence, indexed schedules, recalculation triggers, recipient/Event constraints and delivery uniqueness. No defaults/backfill on existing Tasks. Requires 0006. Apply before reminder-enabled server startup.

## 0012 — Private personal templates (T3)

Adds owner-scoped immutable templates, versions, items and durable Save receipts;
extends the existing T2 Apply receipt constraints without rewriting existing rows.
No old migration is edited. All new tables deny direct browser access through
RLS and revoked PUBLIC/anon/authenticated privileges. Runtime owner checks remain
mandatory. PostgreSQL 17.11 acceptance verifies 0001–0012 checksums and safe no-op.
Development 0012 is applied after the owner explained the separate one-item
T2 test. First execution applied only 0012 (1/11); rerun safely applied none (0/12).
[Activation evidence](../../docs/BUDOGRAPH_EVENT_TEMPLATES_T3_ACTIVATION.md). See [T3 API, safety and acceptance](../../docs/BUDOGRAPH_EVENT_TEMPLATES_T3.md).

## 0013 — Curated system template identities

Extends the existing receipt identity CHECK with bounded curated- slugs at version 1. Original starter v1, personal UUID versions, existing outcome bounds, receipts, RLS and immutability remain. No catalog table or data backfill. Runtime catalog lookup is mandatory. Historical files 0001–0012 must not change. T4.1 stage documentation records actual isolated acceptance and development activation; use the normal checksum-enforcing migration runner only against a verified target with a recoverable backup.
