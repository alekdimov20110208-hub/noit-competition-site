# Changelog

## 2026-12-24 · DP-03 local review candidate

- Added bounded, versioned registration fields and review for the four v1 profiles.
- Connected group assignments to shared demand validation and private publication.
- Distinguished unavailable registration states in participant management.
- Added 0028 with contract and assignment guards. Previous migrations are unchanged.
- Preserved the DP-02 conditional local decision with 29 human checks passed and three failed.

## 2026-12-24 · DP-02 local review candidate

- Integrated the verified DP-01 patch on PH04. DP-01 subsequently received
  conditional local acceptance with 18 PASS, 2 FAIL and 2 BLOCKED.
- Added four operational v1 catalogs, editable session presets, eligibility,
  supervision, exclusive spaces, inventory rules and bilingual findings.
- Retained PH04 registration scope and separated authorization from navigation.
  Local migration 0027 extends two restrictive program policies. No data backfill.
- No dependency, license, portal activation or hosted change. Owner review pending.

## 2026-12-23 · DP-01 local review candidate

- Added a bilingual, versioned catalog and an optional immutable binding for
  new events. Migration 0026 leaves all existing events and evidence untouched.
- Integrated selection, confirmation and error feedback with event creation,
  management, editing, archive and duplication. Copies retain the saved pair
  and start with no program or participant data.
- Limited seminar work to compatible profiles and the existing legacy path.
  Kept template review v1 independent of the additional event metadata.
- Added regression checks for the catalog, request validation, profile
  persistence boundaries, migration pins and deterministic Aikido behavior.
  No package, lockfile, asset, external service or activation flag changed.
  Owner acceptance is pending. No new sport-specific engine is available.

## 2026-12-08 — NOIT-03B2C1-R1

- Completed actual built HTTPS/BetterAuth/PostgreSQL browser acceptance.
- Added native capacity, exact rate/issuance limits, exhaustive ACL/catalog,
  commit-loss, in-flight receipt and ordered concurrency checks.
- Corrected demonstrated code acknowledgment target size, wordmark contrast and
  focus on code/form entry; preserved the approved registration design and semantics.
- Added a reviewed evidence-controller demo entrypoint and local guide. No new
  dependencies, assets, migration SQL, auth core or production configuration changes.
- Preserved the stopped C1 evidence; historical C1 results below remain historical.

## NOIT-03B2C1 — local partial candidate, 2026-12-07

- Added migration0021, exact v4/21 distribution and preserved v2/v3 profiles;
  CODE/SESSION hashing, explicit refresh/logout, Organizer revocation, INITIAL
  receipts, monotonic expiry ceilings and atomic trailing rate controls.
- Added thin portal routes and public dispatch before authentication effects,
  Organizer settings and BG/EN code-save/form/private-status source.
- Source native fresh21 and16/17/18/19/20 upgrades passed; emitted20→21 and
  refusal/rollback checks passed. Production build passed with the exact Rollup
  diagnostic still blocked. Unit/API and PG intake/access checks passed.
- Stage3 stopped on an unexpected `dns` guard denial during numeric-loopback
  listener binding. Browser, actual Organizer sign-in, responsive/accessibility
  acceptance and complete integrated security acceptance are NOT VERIFIED.
  Feature remains disabled; no real-data/pilot/deployment approval is implied.

## Kanban K1-A — local

- Tasks now offers List and Board views within the selected Event. The views
  share filters, task links and the existing Task Drawer.
- See the [local verification and acceptance procedure](docs/BUDOGRAPH_KANBAN_K1_A.md).

## Deployment D1 — 2026-10-18, owner-confirmed HUMAN PASS 8/8

- Add Fastify frontend serving with SPA/API separation, cache/CSP/security headers.
- Add strict deployment flags/exact-IP proxy trust, safe auth forwarding,
  production entry/build provenance and read-only migration startup checks.
- Serialize reminder passes with PostgreSQL session advisory locks.
- Add manual Render native recipe, production env example, local rehearsal and
  release/recovery documentation; verify isolated SQL/TLS/restore and LOCKED UI.
- Fix stale schema test expectation to the existing 13 immutable migrations.
- Record **D1 HUMAN PASS — 8/8, owner-confirmed**, for locally verified
  repository-side production readiness and authorize its Git checkpoint.
- **PRODUCTION SECURITY GATES: PARTIAL**; public HTTPS/ingress/cookies, real email,
  production grants, persistent abuse limits and provider recovery remain open.
- No public provisioning, real email/DNS, shared DB writes, development restart
  or migration-file change. Accepted Templates/Event Management are preserved;
  Calendar C1 integration and D2 are not started.

## 2026-10-18 — T4.2 owner acceptance and final Event Templates checkpoint

- Record **T4.2 HUMAN PASS — 8/8**, personally confirmed by the owner: 25 system
  templates / 213 blueprint Tasks; one owner Apply in a new Event starting
  2026-12-20 (Europe/Sofia) created exactly two Tasks and three application
  History entries, with date-only deadlines 2026-10-25 / 2026-11-08.
- Mark the initial-release Event Templates library complete and preserve earlier
  HUMAN PASS, B.1, personal templates, receipts and LOCKED Stages 1–7. No new
  record identifiers are inferred and Codex does not repeat the owner's Apply.
- Limit this checkpoint to acceptance documentation, non-destructive final
  regression checks, reviewed Git commit and normal push. Historical SQL/browser
  results below remain implementation evidence, not fresh checkpoint reruns.
- Preserve development runtime, TLS, database and migrations 0001–0013; no 0014,
  restart, deployment, real email activation or new feature work.

## 2026-10-17 — Event Templates T4.2

- Add 12 distinct original BG/EN plans / 101 Tasks; preserve all accepted v1
  blueprints. Total: 25 system templates including the separate starter.
- Reuse the server catalog and T2 atomic Apply; no migration, dependencies or
  new category values. Broaden the displayed Aikido/Logistics labels to match
  the new scope. Extend content/filter/Review/browser regression checks.
- Verify isolated PostgreSQL Templates 65 PASS, Event regressions 77 PASS,
  frontend 329 PASS, backend 201 PASS / 54 opt-in skips, T4.1/T4.2 browser
  26/26 PASS, T1/T2/T3 34/29/7 PASS and 112 unchanged LOCKED comparisons.
- Activate development catalog with one backend-only restart to PID 39920,
  verified actual TLS/readiness and preserved B.1/18 static table hashes.
  No live Apply/Save, development migration, commit, push or deployment.
- Update product roadmap; T4.2 Human Acceptance remains PENDING. Full evidence
  and first-run test limitations: [T4.2 report](docs/BUDOGRAPH_EVENT_TEMPLATES_T4_2.md).

## 2026-10-17 — T3 owner acceptance and Git checkpoint

- Record **T3 HUMAN PASS — 8/8**, explicitly confirmed by the owner after technical
  verification and activation: reviewed two-Task Save, refresh persistence, reuse
  in another authorized Event, correct preview dates/time, one Apply producing
  exactly two Tasks, and expected History with existing data preserved.
- The owner personally performed live Save and Apply. No new destination IDs or
  exact operation timestamps are inferred. Earlier activation/PENDING entries
  below remain historical observations.
- Preserve migration 0012 already applied in development, private storage, the
  shared T2 engine, T1/T2 HUMAN PASS 6/6, B.1 and LOCKED Stages 1–7. Limit this
  checkpoint to reviewed source control and documentation; no restart/deployment/T4.

## 2026-10-17 — T3 controlled development activation

- Record the owner's separate additional one-item T2 test without changing the
  original HUMAN PASS 6/6. Read-only proof confirms 3 Tasks, 2 receipts, 6 History.
- Verify development fingerprints/TLS, unchanged source/environment/CA and original
  migrations; create and verify the encrypted pre-0012 recovery backup.
- Apply only 0012 (1/11), verify checksum and no-op (0/12), then gracefully replace
  backend 22316 → 24392 once. Vite 27776 and Supabase remain unchanged.
- Verify actual new runtime TLS/readiness, owner-authenticated list/source reads,
  curated preview and History. Preserve 14 existing table snapshots, B.1 and
  all three T2 Tasks; four new private tables remain empty.
- Leave live personal Save/Apply NOT RUN and T3 HUMAN ACCEPTANCE PENDING.
  [Full activation and owner procedure](docs/BUDOGRAPH_EVENT_TEMPLATES_T3_ACTIVATION.md).

## 2026-10-17 — Event Templates T3

- Implement private PostgreSQL CREATE/LIST/DETAIL/REUSE, immutable generated
  blueprint versions/items, reviewed context opt-in and atomic idempotent Save.
- Extend the accepted T2 engine for saved templates; preserve curated behavior,
  destination permissions, receipts, normal initial Task state and safe History.
- Add migration 0012 and BG/EN responsive My Templates workflow. No dependencies.
- Verify real PostgreSQL T2/T3 40 PASS, Event Management 77 PASS, browser T3 7 PASS,
  T1 34 PASS, T2 29 PASS and 112 unchanged LOCKED comparisons.
- Stop development activation before writes/restart on an additional T2 demo
  Task/receipt pending owner clarification. Human T3 pending; no live personal
  Save/Apply, commit, push or deployment. See [T3 report](docs/BUDOGRAPH_EVENT_TEMPLATES_T3.md).

## 2026-10-17 — Accepted TLS and Event Templates T1–T2 checkpoint

- Record the owner's **T2 HUMAN PASS — 6/6**, confirmed in the Git checkpoint
  request. Preserve T1 HUMAN PASS 6/6, B.1 HUMAN PASS and Event Management Stages
  1–7 LOCK records. This is source control and acceptance documentation, not T3.
- Record the later real PostgreSQL 17.11 acceptance: 27/27 PASS, real SQL rollback,
  same-key concurrency and durable pool/process recovery. Include the expanded
  isolated suite and strict loopback-address representation fix.
- Record development migration 0011 activation (1 applied/10 existing; safe
  repeat 0/11) and the one authorized non-watch backend replacement. Actual
  application connections verified TLS 1.3, chain and hostname; active secrets,
  CA material, local test data, backups and diagnostic artifacts stay outside Git.
- Prepare one initially empty synthetic T2 acceptance Event through canonical
  Event Create before the owner's personal acceptance. No live Apply or other
  data operation is performed during this checkpoint.
- Final non-destructive checks: frontend 319 PASS; backend 171 PASS/28 opt-in
  database SKIP; TypeScript, lint and both builds PASS. Retain the >500 kB Vite
  warning and unrelated locked frontend formatting limitation.

## 2026-10-16 — Later TLS activation, B.1 and T1 acceptance

- After the inactive source patch below, owner-authorized activation verified
  actual client-to-pooler TLS with the external trusted CA and no plaintext fallback.
- Record B.1 HUMAN PASS for its synthetic seminar demonstration and **T1 HUMAN
  PASS — 6/6** for the curated catalog, selection and calendar-date preview.
  Detailed provenance is in the B.1/T1 reports and the subsequent T2 activation
  report. Historical source-only evidence below remains unchanged.

## 2026-10-16 — Verified PostgreSQL TLS source patch, inactive

- Require an external trusted CA bundle and full certificate/hostname verification
  for remote and production PostgreSQL connections through the shared pool.
  Reject URL query overrides and unsafe transport combinations; retain deliberate
  non-production loopback plaintext compatibility and existing pool behavior.
- Add 14 focused TLS tests, safe configuration placeholders and activation docs.
  Focused suite: 30 PASS; backend unit suite: 160 PASS; typecheck/scoped lint PASS.
  Live application TLS verification and shared integration are NOT RUN.
- Source only: no backend/Vite restart, active environment edit, database write,
  migration, Supabase setting change, browser session change or demo setup.
  Event Management Stages 1–7 and historical LOCK evidence remain preserved.
  Runtime activation requires separate owner authorization.

## 2026-10-15 — Event Management Stage 7 Final LOCK

- Record project-author **HUMAN PASS — 6/6 on 2026-10-15** at accepted implementation
  `c83e4a3123e64ea95c9fc95f912c99472e46a09f`. Stage 7 is TECHNICAL PASS and LOCKED;
  Event Management Stages 1–7 are LOCKED, with Stages 1–6 preserved.
- Preserve separate independent/shared technical counts, historical failures and
  the original **88/89 MATCH — PRE-EXISTING DISCREPANCY**, cause unestablished;
  security PASS remains under the author-approved narrow exception, with the fresh
  89/89 baseline preserved at the recorded audit.
- Documentation only: no product/test/configuration/migration change, database
  connection/mutation, test matrix/build, service restart, ignored-evidence change
  or visual-reference regeneration. No later stage is started. Earlier entries
  retain their historical pre-acceptance states.

## 2026-10-15 — Event Management Stage 7 shared technical acceptance

- Promote exactly 43 reviewed files after read-only session investigation and the
  author's narrow baseline exception; perform exactly one backend-only reload.
  Preserve shared Vite, PostgreSQL, Stage 1–6 LOCK records and frozen references.
- Direct shared Clear and critical regressions pass 101 browser groups / 125
  layouts / 10 stress cases, plus eight HTTP boundary/replay groups; frozen
  visuals pass 112 comparisons and two negative controls. Promoted quality checks
  pass; migration rerun reports 0 applied / 10 existing.
- Preserve all original business/history/accounts, the remaining 88 original
  session fingerprints and all 89 fresh-baseline session fingerprints. Original
  88/89 discrepancy remains recorded, cause unestablished, consistent with the
  author's reported login; no additional security anomalies found.
- TECHNICAL PASS; conditional single implementation commit/non-force publication
  authorized. Human Acceptance PENDING; Stage 7 NOT LOCKED; no later stage started.
  The preparation entry below records its historical pre-integration state.

## 2026-10-14 — Event Management Stage 7 prepared in isolation

- Add Organizer-authorized Event-scoped Clear with canonical digest/name review,
  atomic soft deletion/activity and additive durable receipt migration 0010.
- Preserve Change links through later edits; expose bounded removed references
  and membership-authorized read-only retained Task context/deep links.
- Add localized accessible confirmation, conflict/no-op/same-UUID recovery and
  controlled fixture verification; preserve Stages 1–6 reports and references.
- Independent frontend/backend/PostgreSQL, browser/regression/frozen-screen,
  quality/security/preservation gates pass; shared integration remains pending.
  No commit/push, Human PASS, Stage 7
  LOCK, deployment, shared reload or later-stage work is claimed.

## 2026-10-14 — Event Management Stage 6 final documentation LOCK

- Record explicit project-author HUMAN PASS — 6/6 on 2026-10-14 and finalize Stage 6 LOCK at accepted implementation `2626810e0cb7bc3533f3ec2bdb52484d42390d92` (`feat(app): add safe event archiving`), preserving TECHNICAL PASS and shared backend/security PASS.
- Lock exact Organizer/non-owner eligibility, canonical name/version confirmation, durable Archive receipts, atomic history, archived read-only retention and established no-op/replay behavior. Preserve Stage 1–5 LOCKs, technical counts, failed harness records and historical pending states.
- Documentation only: no product/test/schema/dependency/configuration/data/credential/evidence changes, automated suite/build/browser/PostgreSQL execution, database connection or service restart. Stages 1–6 are LOCKED; Stage 7 is NOT STARTED. The implementation entry below retains its historical pre-acceptance state.

## 2026-10-14 — Event Management Stage 6 Archive Event

- Add same-Event Organizer Archive (including non-owner), exact name/version confirmation, atomic state/history and durable same-UUID recovery with additive 0009.
- Add accessible confirmation/recovery, separated management lifecycle action and historical read-only notice; preserve archived-source Duplicate and personal notification read state.
- Make notification Event-first locking explicit; verify authorization, retention, rollback, independent races and original locked interiors without changing prior assertions/references.
- Complete the author's one controlled shared-backend reload, direct Archive/Stage 1–5 regressions and preservation gates: TECHNICAL PASS. Vite/PostgreSQL stay running; 0009 rerun applies no SQL. Human Acceptance remains PENDING, Stage 6 is NOT LOCKED and Stage 7 is NOT STARTED.

## 2026-10-13 — Event Management Stages 4 + 5 LOCK

- Record project-author Stage 4 HUMAN PASS, Stage 5 HUMAN PASS and combined 6/6 PASS on 2026-10-13; finalize LOCK at implementation `d2b4340a079ebaf7d3ad9149624e0cdca544b762` (`feat(app): add safe event duplication`).
- Lock narrowly scoped durable `EVENT_DUPLICATE` receipts and Organizer-only metadata duplication from active/archived sources. Preserve exact copied/excluded fields, replay/authorization guarantees, recorded test counts and known limitations.
- Preserve Stage 1–3 LOCK records and historical failures/PENDING states; distinguish author-confirmed checks from automated results and ignored local evidence from committed documentation.
- Documentation only: no product/test code, migration, dependency, configuration, infrastructure, credential or data change; no product test suites or restart. Stage 6 Archive Event and Stage 7 Clear All Tasks remain NOT STARTED; the unrelated shortcut is untouched and excluded.

## 2026-10-12 — Event Management Stages 4 + 5

- Add actor-scoped durable Event command receipts, canonical payload conflicts and atomic authorization/effects/history/replay with additive migration `0008`.
- Add Organizer-only metadata duplication from active/archived sources: reviewed name/timezone, explicit dates, fresh active identity and sole requesting Organizer; no operational records copied.
- Add BG/EN copy-boundary guidance, pending controls, same-key refresh recovery after uncertain responses and explicit source-version conflict recovery. Preserve Stage 1–3 LOCK records and existing Create/Edit APIs.
- Add real PostgreSQL concurrency/process/rollback/integrity and browser coverage; preserve failed evidence and original visual references. Both stages and combined verification are TECHNICAL PASS, including direct shared-backend Duplicate/History after exactly one owner-authorized reload.
- Human Acceptance PENDING; Stage 4 + 5 NOT LOCKED; Stages 6–7 NOT STARTED. No dependency, established password, infrastructure or historical-record rewrite.

## 2026-10-11 — Event Management Stages 2 + 3 LOCK

- Record explicit project-author Human Acceptance — 6/6 PASS on 2026-10-11 and LOCK Stage 2 Detail & UX and Stage 3 Event History at implementation `9372f4974f1746008f1d3f3ec2c2b7b65e4535bc`.
- Document precise accepted scopes and preserve Stage 1 LOCK, existing technical evidence, historical failures and pre-acceptance PENDING states. Keep current-name/history limitations, 572.83 kB advisory and competition-year boundary.
- Documentation only: no application, test, schema, dependency, configuration, infrastructure, credential or data change; no product/browser/PostgreSQL/password matrix or restart. Stages 4–7 remain NOT STARTED; the unrelated shortcut stays excluded.

## 2026-10-11 — Event Management Stages 2 + 3

- Clarify existing Create/Edit hierarchy, required fields, calendar-date and timezone guidance, accessible descriptions and pending controls; retain canonical validation, conflicts and successful-save navigation.
- Add read-only, membership-authorized Event history with deterministic 50-record PostgreSQL cursor pages, current actor/target names, actual recorded versions, status and coordination-presence changes, and scoped Task/Change links.
- Add only a History link to management rows for Stage 3 compatibility; preserve Stage 1 controls, filters, permissions, shell and locked interiors.
- Add focused history, API, PostgreSQL and browser coverage; preserve original references and prior failure evidence. No migrations, dependencies, destructive operations, credential rotation or Stage 4–7 work.
- Human acceptance remains pending; Stage 2 + 3 are not locked. Final technical evidence is recorded separately.

## 2026-10-11 — Event Management Stage 1 LOCK

- Record the project author's explicit Human Acceptance: 6/6 PASS, following Technical PASS, and lock Global Event Listing & Navigation at implementation `8959b51eb054f71ddf9cafe7136f096edcc9b1f5`.
- Update the existing project status and Stage 1 LOCK record with the precise accepted scope, preserved authorization/design/history invariants and links to unchanged evidence.
- Distinguish Active/Archived listing from future Archive Event operations. UX refinements, Event History improvements, durable idempotency, Duplicate Event and Clear All Tasks remain future work; Stage 2 is not started.
- Documentation only: no product, test, database, fixture, credential, environment or infrastructure changes; preserve the unrelated untracked shortcut.

## 2026-10-11 — Event Management Stage 1 verification closure

- Complete the mandatory Profile regression once on isolated local PostgreSQL 17.11: 13/13 functional groups and 20/20 layouts, with verified disposable and runtime cleanup.
- Resolve the evidenced mobile menu/focus and short-sidebar transition measurement races only in the existing browser harness; preserve assertions, deadlines and locked product styling.
- Reconcile all 15 principal PASS suites: 170 functional groups and 831 layout/presentation cases, plus preserved unit/PostgreSQL/concurrency/locked-visual gates; distinguish mocked presentation from real authentication.
- Preserve historical failures, unchanged established accounts/environment/reference files and the unrelated shortcut. Final typechecks, lint, builds and formatting pass; Stage 1 is TECHNICAL PASS. Human Acceptance and LOCK remain pending, and Stage 2 is not started.

## 2026-10-09 — Event Management Stage 1 (technical verification partial)

- Add authenticated global `/events`, membership-scoped listing, Active/Archived and Event-name search.
- Replace switcher Create/Edit actions with one BG/EN Manage link and preserve five bottom items.
- Preserve existing Create/Edit forms/APIs and readable archived workspace links; restrict Edit to active same-Event Organizers.
- Isolate listing reads from Tasks; preserve explicit scope/history and meaningful no-active-Event entry.
- Add responsive/focus, route/controller/listing tests and evidence; real browser gate is blocked by configured login credentials.
- Diagnose the stale ignored Organizer test password without credential changes; resolve all seven visual investigations with strict original-reference comparison and interior-change controls.
- No schema, migration, dependency or deployment; human acceptance/LOCK pending and stages 2–7 not started.

## 2026-10-08 — Profile & Account Settings V1

- Add global authenticated `/account` and desktop/mobile account navigation.
- Allow only validated display-name writes through Better Auth 1.7.7 and refresh canonical identity.
- Add current-password change, prior-session revocation and a new current cookie; strip bearer output.
- Reuse language/theme preferences; add Unicode initials and complete BG/EN messages.
- Keep email/photos behind V2 gates; add focused unit/PostgreSQL/browser checks and docs.
- No schema, dependencies, notification-engine or brand asset changes.

## 2026-10-08 — Task reminders and in-app notifications

- Add durable current-Event TASK_ASSIGNED and TASK_DUE_REMINDER history with personal read state.
- Add fixed 1-day/1-hour/15-minute Task presets, Event timezone schedules and atomic time-removal cleanup.
- Add a bounded PostgreSQL worker, catch-up before deadlines, current-assignee delivery and multi-instance uniqueness.
- Extend the existing header and Organizer Task form with quiet BG/EN controls, explicit failure handling and scoped Task navigation.
- Add immutable migration 0007, deterministic PostgreSQL/browser tests and deployment/user documentation.
- Preserve Task acceptance/version contracts, P1/P2/P3, Dashboard attention and P4A. No email, push, realtime or client polling.

## 2026-10-06 — BudoGraph P4A

- Add isolated server-only Resend HTTP delivery and BG/EN HTML/plain-text emails.
- Hide production invitation bearer links; support pending-send failure and scoped,
  rate-limited resend with token rotation and unchanged expiry.
- Add Better Auth verification and recovery, closed public signup, verified-session
  enforcement and session revocation after password reset.
- Extend existing AuthShell with localized accessible recovery/verification states.
- Add provider, real Better Auth/PostgreSQL and browser tests, setup/security docs.
- No dependency or migration changes. Real inbox human gate NOT RUN.

## 2026-10-06 — BudoGraph P3C

- Connected existing Dashboard Operational Changes to canonical current-Event P3 reads and durable links.
- Added deterministic personal Change attention with one reason per Change; missing Plan B alone is excluded and Task attention stays independent.
- Clarified response coordination ownership and the Decision/Response/optional Plan B hierarchy in BG/EN.
- Preserved Member read-only access and locked composition; no migration, dependency, AI, notification or realtime addition.
- Added focused integration/browser coverage and current documentation.

## 2026-10-05 — BudoGraph P3B

- Extended Change with one current Decision, operational Response and optional Plan B.
- Added immutable migration 0005 preserving P3A Changes, Task links and owners.
- Preserved Organizer-only authoring, read-only Members and one expectedVersion boundary.
- Added atomic presence-based activity for response add/edit/clear without prose duplication.
- Extended localized detail/forms and retained stale drafts until explicit reload.
- Added PostgreSQL/browser coverage for concurrency, rollback and live Task independence.
- Preserved locked P1/P2/P3A designs; no AI, automatic execution or dependencies.

## 2026-10-05 — BudoGraph P3A

- Added Event-scoped Change records and explicit affected Task links in migration 0004.
- Added Organizer create/edit, Member reads, expectedVersion/409 and atomic business history.
- Projected current Task assignees, deadlines and statuses without duplicated snapshots.
- Added localized Changes list/detail/forms, durable routes and Event-switch isolation.
- Renamed the existing navigation placeholder; retained locked core designs and semantics.
- Added focused unit/PostgreSQL/browser coverage and P3A documentation, without dependencies.
- P3B / Plan B remains unimplemented.

## 2026-10-04 — BudoGraph P2C

- Added secure Event invitations, Organizer pending-invitation management and revocation.
- Added existing-account acceptance and invite-only registration through Better Auth.
- Added real active MEMBER onboarding, Team/Event-switcher and Task assignment integration.
- Added immutable migration 0003 and token/referrer/logging protections.
- Email delivery remains unconfigured; explicit one-time development links are available.
- Preserved locked Dashboard/Tasks/Team composition and P1/P2A/P2B responsibility semantics.
- Added focused automated/browser verification and setup/user/security documentation.

## 2026-10-17 — Templates T4.1

Added 12 versioned, bilingual curated plans (108 Tasks), an authenticated authoritative catalog read API, search/filters/detail/selection and shared T2 Review/Apply/recovery/History support for curated slugs. Original starter and owner-only personal templates remain. Added receipt migration 0013 and the persistent product roadmap with internal planning estimates. Technical evidence and pending Human Acceptance: docs/BUDOGRAPH_EVENT_TEMPLATES_T4_1.md. No commit/push in this stage.

### T4.1 development activation — 2026-10-17

Owner clarified the additional T3 application. Preserved all five Tasks and three receipts; applied 0013 after verified TLS, recoverable backup and isolated acceptance. One graceful backend replacement is active (PID 33112); Vite is unchanged. Live catalog and original/private/curated Preview reads succeeded without Apply. Corrected the BG/EN duration label for singular/plural wording. Human Acceptance is pending; no commit/push. See docs/BUDOGRAPH_EVENT_TEMPLATES_T4_1_ACTIVATION.md.

### T4.1 final owner Human Acceptance and Git checkpoint — 2026-10-17

**T4.1 HUMAN PASS — 8/8, owner-confirmed.** The owner personally verified all 12 new BG/EN templates (108 Tasks; 13 system templates including the unchanged starter), real search/category/difficulty filters, details and exactly two reviewed deadlines (2026-10-23 / 2026-10-30) in a fresh empty Event. One owner-confirmed Apply created exactly two new Tasks and three application History entries. Built-in/My Templates, T1/T2/T3, B.1 and LOCKED Event Management remain preserved. Migration 0013 is applied and controlled development activation completed. The internal ten-workstream roadmap is included. The owner authorized the audited commit and safe normal push; no T4.2, new live Apply, migration, runtime restart or deployment is part of this checkpoint.

## 2026-11-01 — D5-B1 local public registration

- Added gated local self-service registration with native Better Auth credentials, atomic verification outbox and durable abuse admission.
- Added BG/EN signup, safe verification continuation and direct Create Event from the empty Dashboard.
- Public signup remains OFF by default; hosted activation is blocked pending separate approval and independent review.
- Added isolated security/SQL/browser tests and [implementation evidence](docs/BUDOGRAPH_D5_B1_PUBLIC_REGISTRATION.md). No deployment or new migration/dependency.

## PS01 — 2026-11-28 (local review only)

Added persistent seminar configuration/entities/sessions, authoritative domain integration, actual task links, Organizer-recorded consent, exact approval, atomic PostgreSQL application, durable receipts and event/relationship guards. Added local PostgreSQL/bootstrap/account workflows, two real browser seminar scenarios and security/concurrency/migration evidence. Preserved RC3.1 and predecessors; no commits or publication. Human acceptance pending.

## PS01.1 — 2026-11-28

39 локализирани теми за контекстна помощ; конкретни заглавия и подредба на семинарните форми според ширината на диалога; общ стил на native отметките; изрични локализирани дати и 24-часов вход за семинарни часове. Без промени по сървърна бизнес логика, алгоритми, миграции или зависимости.
