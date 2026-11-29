# BudoGraph 2.0 — production compatibility

This is an unpublished local source candidate. It is not authorization to publish,
migrate a hosted database, or change infrastructure. Node 24.16.0 and pnpm 11.9.0
are the verified toolchain. Preserve GPL-3.0-only and third-party notices.

## Canonical distribution

`server/migrations/production-manifest.json` pins exactly 0001–0019. All SQL files
are flat in that directory. Names, identities and bytes of the accepted migrations
are unchanged. The build verifies the contract and copies the exact SQL, manifest
and catalog references into `server/dist/migrations` for emitted executables.

The manifest pins full PostgreSQL 17 catalog snapshots for production and staging:
tables, columns/defaults/types, keys/constraints, indexes and their validity,
functions and definitions, ownership/ACLs, RLS/policies, triggers and enablement,
and creator default privileges. Separate exact 16/17/18 prefixes are migration
continuation contracts. They are never startup-compatible states for the primary
or recovery application. Verification reads state; it does not create objects.

## Explicit commands

After dependency installation with the frozen lockfile:

```text
pnpm typecheck
pnpm server:typecheck
pnpm test
pnpm server:test
pnpm lint
pnpm production:build
pnpm production:check
```

Production startup: `pnpm production:start` (the actual entry is
`node server/dist/src/production.js`). Startup requires the complete 19-schema,
correct identity, least-privilege runtime role and valid catalog. It never applies
migrations. `/api/health/ready` is a real database readiness check. Frontend HTML
requests require `Accept: text/html`, as before; the API remains same-origin.

Migration is a separate approved operation, using a separately provisioned
postgres session with effective role `budograph_migrator`, never runtime DDL:

```text
pnpm production:migrate --fresh
pnpm production:migrate --upgrade
pnpm production:verify
```

`--fresh` refuses existing application state. `--upgrade` accepts only an exact
verified 16, 17, 18 or 19 prefix/catalog and checks immutable history before SQL.
The same advisory lock covers preflight and the unchanged per-file transactional
runner. Each migration and its history row commit together. Earlier successful
files remain committed if a later file fails. Resume with the same reviewed bytes,
not edited history or down migrations. Repeat at 19 reports 0 applied / 19 already
applied. Unknown histories, checksum changes, invalid catalog and identities fail
closed. Initial identity provisioning is an explicit separate owner operation;
no deployment/startup silently seeds or reclassifies existing records.

Historical D2 activation/bootstrap source is retained for audit. Its 16-file pins
are separate in `server/staging/historical-manifest-16.json`. Activation only uses that exact historical subset and its initial-empty-catalog
guard refuses populated application databases before mutation. It is not the BudoGraph 2.0 upgrade
procedure and has no advertised package command in this distribution.

## Configuration and local validation

`server/.env.example` contains placeholders only. Production needs verified TLS
CA, independent runtime database credentials, explicit database identity pins,
same-origin HTTPS Better Auth/public URLs, operational HMAC/encryption secrets and
the accepted transactional email configuration. STAGING requires its exact identity
and origin pins and disabled reminder worker. Never put real values in source or
client variables. No environment file is loaded implicitly by production startup.

The internal PUB01.1 QA package provisions disposable PostgreSQL, a private local
CA and an HTTPS proxy. Test-only DNS mapping routes the pinned staging-shaped
hostname to the witnessed loopback cluster; it blocks other network targets. This
does not change application guards, OS hosts, provider settings or certificate
stores. The actual production server and migration executable enforce TLS and
identity checks. QA binaries, generated keys, credentials, dumps and evidence are
not part of this source-only distribution.

## Recovery and publication

The exact historical application rejects 19 migration history. A separate
historical-derived recovery candidate recognizes only the complete reviewed 19
schema, enforces the catalog and limits seminar events to reads. It is never the
primary release. Full restore to the pre-migration 16-schema plus historical code
is a separate recovery option; it loses post-backup writes and requires explicit
authorization for restore/cutover and any infrastructure target changes.

Before any hosted action, independent review and explicit owner approvals must
close provider isolation, exact hosted history/catalog/identity, role/export and
restore privileges, verified backup/restore, maintenance/worker/write suspension
and recovery prerequisites. Local success proves none of those hosted facts.

The source-only archive must be regenerated or reverified against the eventual
published and accepted Git commit. Its unpublished descriptor and hash inventory
allow a clean source extraction build without pretending it is that future commit.
