// SPDX-License-Identifier: GPL-3.0-only
// Run only on a real independent local production build. Generate transient
// fixture values in memory. Never contact an endpoint or print a diagnostic
// containing exception text, URLs, credentials or private response bodies.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  readFileSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { renderInputs } from "./helpers/journey-hosted.mjs";
import { STAGING } from "../server/dist/src/staging/target.js";
import {
  assertCleanDeployment,
  verifiedD3,
} from "../server/dist/src/staging/deployment.js";
import { issueWindow } from "../server/dist/src/participant-portal/profile.js";
import { readServerEnv } from "../server/dist/src/config/env.js";
import { readDeploymentEnv } from "../server/dist/src/config/deployment.js";
import {
  validateRuntimeConnection,
  readProductionDatabaseIdentity,
} from "../server/dist/src/db/identity.js";
import { createApplicationServices } from "../server/dist/src/runtime.js";
import { createEmailTasks } from "../server/dist/src/email/service.js";

const sha = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const receiptPath = resolve("server/dist/release.json");
const pre = process.argv[2] === "--dirty";
const stats = {
  checks: [],
  version: process.version,
  mode: pre ? "PRECOMMIT_REFUSAL" : "CLEAN_BUILD",
  started: new Date().toISOString(),
};
let stage = "source",
  attempts = 0;
const verify = (id, result) => {
  stage = id;
  assert(result && !stats.checks.includes(id));
  stats.checks.push(id);
};
function mustFail(id, fn, code) {
  let thrown;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  verify(
    id,
    thrown && (!code || String(thrown.message).endsWith("[D3-" + code + "]")),
  );
}
const random = () => randomBytes(32).toString("base64");
const operations = {
  BETTER_AUTH_SECRET: random(),
  RATE_LIMIT_HMAC_KEY: random(),
  EMAIL_OUTBOX_KEY_ID: "fixture",
  EMAIL_OUTBOX_KEYS: JSON.stringify({ fixture: random() }),
};
const git = (...args) =>
  execFileSync(
    "git",
    ["--no-optional-locks", "--no-replace-objects", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();

async function inspect() {
  const initial = sha(receiptPath);
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  verify(
    "build.real-git",
    receipt.baseCommit === git("rev-parse", "HEAD") &&
      Boolean(git("status", "--porcelain", "--untracked-files=all")) === pre &&
      receipt.workingTreeModified === pre &&
      receipt.node === "v24.16.0" &&
      receipt.packageManager === "pnpm@11.9.0" &&
      !Object.hasOwn(receipt, "sourceDistribution"),
  );
  verify(
    "build.independent-source-binding",
    receipt.sourceSha256 === process.argv[3] &&
      process.argv.length === 4 &&
      ["--dirty", "--clean"].includes(process.argv[2]),
  );
  verify(
    "target.fixed",
    STAGING.projectRef === "hrgheeraknrcsasbrkxt" &&
      STAGING.host === "aws-1-eu-central-1.pooler.supabase.com" &&
      STAGING.databaseId === "39a0dafe-0888-4d0a-96c0-a8afd54c7ed7" &&
      STAGING.origin === "https://budograph-staging-d3.onrender.com" &&
      STAGING.service === "srv-dbj45tg473hc73b4ecog" &&
      !STAGING.offline &&
      sha(STAGING.caFile) === STAGING.caSha256,
  );
  const off = renderInputs(receipt, operations, undefined);
  const release = {
    commit: receipt.baseCommit,
    source: receipt.sourceSha256,
    origin: STAGING.origin,
  };
  const reference = issueWindow(
    release,
    operations.RATE_LIMIT_HMAC_KEY,
    randomUUID(),
  ).authorization;
  const on = renderInputs(receipt, operations, reference);
  const different = "0".repeat(40);
  const bad = [
    ["A01", { BUDOGRAPH_DEPLOYMENT_ENV: "production" }],
    ["A02", { NODE_ENV: "test" }],
    ["A03", { EXPECTED_SUPABASE_PROJECT_REF: STAGING.productionRef }],
    ["A04", { EXPECTED_DATABASE_ID: randomUUID() }],
    ["A05", { EXPECTED_DATABASE_HOST: "pg.invalid" }],
    ["A06", { DATABASE_TLS_MODE: "disable" }],
    ["A07", { DATABASE_TLS_CA_FILE: "wrong.invalid" }],
    ["A08", { PUBLIC_APP_URL: "https://other.invalid" }],
    ["A09", { BETTER_AUTH_URL: "https://other.invalid" }],
    ["A10", { BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "yes" }],
    ["A11", { BUDOGRAPH_PUBLIC_SIGNUP_ENABLED: "true" }],
    ["A12", { REMINDER_WORKER_ENABLED: "true" }],
    ["A13", { EMAIL_MODE: "disabled" }],
    ["A14", { WEB_CONCURRENCY: "2" }],
    ["A15", { SERVE_FRONTEND: "false" }],
    ["A16", { BUDOGRAPH_MAINTENANCE: "true" }],
    ["A17", { EMAIL_DISPATCH_PAUSED: "true" }],
    ["A18", { EMAIL_CLEANUP_PAUSED: "true" }],
    ["A19", { NODE_TLS_REJECT_UNAUTHORIZED: "0" }],
    ["B02", { RENDER: "false" }],
    ["B03", { RENDER_SERVICE_ID: "srv-other" }],
    ["B04", { RENDER_EXTERNAL_URL: "https://unrelated.invalid" }],
    ["B05", { IS_PULL_REQUEST: "true" }],
    ["B06", { RENDER_GIT_REPO_SLUG: "unknown/site" }],
    ["B07", { RENDER_GIT_BRANCH: "unsupported" }],
    ["B08", { HOST: "127.0.0.1" }],
    ["B09", { PORT: "9000" }],
    ["B10", { RENDER_GIT_COMMIT: "short" }],
    ["B11", { BUDOGRAPH_EXPECTED_COMMIT: different }],
    ["B12", { BUDOGRAPH_EXPECTED_SOURCE_SHA256: "invalid" }],
    [
      "C01",
      { RENDER_GIT_COMMIT: different, BUDOGRAPH_EXPECTED_COMMIT: different },
    ],
  ];
  for (const [mode, env] of [
    ["OFF", off],
    ["D3", on],
  ]) {
    for (const [code, change] of bad)
      mustFail(
        mode + "." + code,
        () => assertCleanDeployment({ ...env, ...change }),
        code,
      );
  }
  for (const [id, change] of [
    ["one-flag", { ...off, BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "true" }],
    ["no-profile", { ...on, BUDOGRAPH_PORTAL_PROFILE: undefined }],
    ["no-approval", { ...on, BUDOGRAPH_PORTAL_WINDOW: undefined }],
    ["untrusted-proxy", { ...on, TRUSTED_PROXY_IPS: "127.0.0.1" }],
    [
      "stale-material",
      { ...on, BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "false" },
    ],
    ["unrecognized-option", { ...on, BUDOGRAPH_PORTAL_TEST: "true" }],
    ["bad-profile", { ...on, BUDOGRAPH_PORTAL_PROFILE: "all-users" }],
  ])
    mustFail(id, () => assertCleanDeployment(change), "A10");
  mustFail("foreign-host", () =>
    assertCleanDeployment({
      ...on,
      RENDER_SERVICE_ID: "srv-other",
      RENDER_EXTERNAL_URL: "https://other.invalid",
      BUDOGRAPH_DEPLOYMENT_ENV: "production",
    }),
  );
  verify("not-issued-object", !verifiedD3({ ...release, window: reference }));
  if (pre) {
    mustFail("OFF.C02", () => assertCleanDeployment(off), "C02");
    mustFail("D3.C02", () => assertCleanDeployment(on), "C02");
    verify("receipt.intact", sha(receiptPath) === initial);
    return;
  }

  for (const [mode, env] of [
    ["OFF", off],
    ["D3", on],
  ]) {
    const approval = assertCleanDeployment(env);
    const config = readServerEnv(env);
    const identity = readProductionDatabaseIdentity(env);
    validateRuntimeConnection(config.databaseUrl, identity);
    verify(
      mode + ".auth-and-origin",
      config.publicSignupEnabled === false &&
        config.participantPortalEnabled === (mode === "D3") &&
        config.databaseTls.mode === "verify-full" &&
        config.betterAuthUrl === STAGING.origin &&
        config.publicAppUrl === STAGING.origin,
    );
    verify(
      mode + ".runtime",
      verifiedD3(approval) &&
        Object.isFrozen(approval) &&
        readDeploymentEnv(env).trustedProxyIps.length === 0 &&
        identity.databaseId === STAGING.databaseId &&
        identity.environment === "staging" &&
        approval.commit === release.commit &&
        approval.source === release.source,
    );
    mustFail(
      mode + ".C04",
      () =>
        assertCleanDeployment({
          ...env,
          BUDOGRAPH_EXPECTED_SOURCE_SHA256: "f".repeat(64),
        }),
      "C04",
    );
    for (const [code, invalid] of [
      ["C02", { workingTreeModified: true }],
      ["C03", { sourceDistribution: "unpublished-source-candidate" }],
      ["C05", { node: "v20.0.0" }],
      ["C06", { packageManager: "pnpm@9.0.0" }],
    ]) {
      // Negative-only cases. A temporary copy holds the exact compiler
      // output plus one corrupted field. Never touch the real build.
      const parent = realpathSync(tmpdir());
      const temp = mkdtempSync(join(parent, "ph02-refusal-"));
      const target = join(temp, "dist");
      const write = (path, data) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, data, { flag: "wx" });
      };
      try {
        for (const file of [
          "staging/deployment",
          "staging/target",
          "staging/release-target",
          "config/environment-error",
          "participant-portal/profile",
          "operations/crypto",
        ]) {
          const asset = "src/" + file + ".js";
          write(join(target, asset), readFileSync("server/dist/" + asset));
          assert.equal(sha(join(target, asset)), sha("server/dist/" + asset));
        }
        write(join(target, "package.json"), JSON.stringify({ type: "module" }));
        write(join(temp, "staging/fresh-ca.pem"), readFileSync(STAGING.caFile));
        write(
          join(target, "release.json"),
          JSON.stringify({ ...receipt, ...invalid }),
        );
        const guard = await import(
          pathToFileURL(join(target, "src/staging/deployment.js")).href
        );
        mustFail(
          mode + "." + code,
          () =>
            guard.assertCleanDeployment({
              ...env,
              DATABASE_TLS_CA_FILE: join(temp, "staging/fresh-ca.pem"),
            }),
          code,
        );
      } finally {
        assert(
          dirname(temp) === parent &&
            realpathSync(temp) === temp &&
            /^ph02-refusal-[a-zA-Z0-9]{6}$/.test(basename(temp)),
        );
        rmSync(temp, { recursive: true });
      }
    }
  }
  for (const [tag, modify] of [
    ["privileged-role", (u) => (u.username = "postgres")],
    ["migrator", (u) => (u.username = "budograph_migrator")],
    ["foreign-project", (u) => (u.username = "budograph_runtime.unknown")],
    ["transaction-pool", (u) => (u.port = "6543")],
    ["another-db", (u) => (u.pathname = "/other")],
    ["another-host", (u) => (u.hostname = "different.invalid")],
    ["ssl-override", (u) => (u.search = "?sslmode=disable")],
  ]) {
    const target = new URL(on.DATABASE_URL);
    modify(target);
    mustFail("db." + tag, () =>
      readServerEnv({ ...on, DATABASE_URL: target.toString() }),
    );
  }
  const badMac = reference.slice(0, -1) + (reference.endsWith("a") ? "b" : "a");
  for (const [tag, value] of [
    ["tamper", badMac],
    [
      "different-build",
      issueWindow(
        { ...release, commit: different },
        operations.RATE_LIMIT_HMAC_KEY,
        randomUUID(),
      ).authorization,
    ],
    [
      "different-source",
      issueWindow(
        { ...release, source: "c".repeat(64) },
        operations.RATE_LIMIT_HMAC_KEY,
        randomUUID(),
      ).authorization,
    ],
    [
      "different-secret",
      issueWindow(release, random(), randomUUID()).authorization,
    ],
  ]) {
    mustFail("reference." + tag, () =>
      readServerEnv({ ...on, BUDOGRAPH_PORTAL_WINDOW: value }),
    );
  }
  const ok = readServerEnv(on),
    genuine = assertCleanDeployment(on);
  const noIO = () => {
    attempts++;
    throw Error("I/O not expected");
  };
  const pool = { connect: noIO, query: noIO };
  const make = (cfg, ref) =>
    createApplicationServices(pool, cfg, createEmailTasks(), noIO, true, {
      release: ref,
    });
  mustFail("runtime.unapproved", () => make(ok, undefined));
  mustFail("runtime.not-reissuable", () => make(ok, { ...genuine }));
  mustFail("runtime.changed-signup", () =>
    make({ ...ok, publicSignupEnabled: true }, genuine),
  );
  mustFail("runtime.changed-mode", () =>
    make({ ...ok, participantPortalEnabled: false }, genuine),
  );
  mustFail("runtime.changed-db", () =>
    make(
      {
        ...ok,
        databaseUrl: ok.databaseUrl.replace(STAGING.host, "changed.invalid"),
      },
      genuine,
    ),
  );
  // Successful composition validates Better Auth's schema against real PG.
  // Browser fixtures check both the compiled handlers and their lease counts.
  verify("pre-db.denials-zero-io", attempts === 0);
  verify("receipt.intact", sha(receiptPath) === initial);
}
try {
  await inspect();
  stats.ok = true;
} catch {
  stats.ok = false;
  stats.failedAt = stage;
  process.exitCode = 1;
}
stats.finished = new Date().toISOString();
process.stdout.write(JSON.stringify(stats) + "\n");
