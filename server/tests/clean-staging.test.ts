// No hosted connections. These tests run unchanged on the later bound artifact.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import {
  STAGING,
  stagingOwnerTarget,
  assertStagingIdentity,
} from "../src/staging/target.ts";
import {
  readProductionDatabaseIdentity,
  validateRuntimeConnection,
} from "../src/db/identity.ts";
import { assertCleanDeployment } from "../src/staging/deployment.ts";
import { FIRST_ACCOUNT } from "../src/staging/first-account.ts";
import { readProductionContract } from "../src/db/production-contract.ts";
import { databaseSslOptions } from "../src/db/tls.ts";
import { stagingFile } from "../src/staging/activation.ts";

const env = {
  NODE_ENV: "production",
  BUDOGRAPH_DEPLOYMENT_ENV: "staging",
  EXPECTED_SUPABASE_PROJECT_REF: STAGING.projectRef,
  EXPECTED_DATABASE_ID: STAGING.databaseId,
  EXPECTED_DATABASE_HOST: STAGING.host,
};
const expected = readProductionDatabaseIdentity(env);
const url = (
  role: string,
  ref = STAGING.projectRef,
  host = STAGING.host,
  port = 5432,
) =>
  "postgresql://" +
  role +
  "." +
  ref +
  ":SYNTHETIC@" +
  host +
  ":" +
  port +
  "/postgres";
test("One exact project, one account target, one reviewed CA and v11 contents", async () => {
  assert.equal(FIRST_ACCOUNT.databaseId, STAGING.databaseId);
  assert.equal(FIRST_ACCOUNT.projectRef, STAGING.projectRef);
  assert.equal(FIRST_ACCOUNT.host, STAGING.host);
  assert.equal(FIRST_ACCOUNT.backend, STAGING.origin);
  assert.equal(
    createHash("sha256").update(readFileSync(STAGING.caFile)).digest("hex"),
    STAGING.caSha256,
  );
  const c = await readProductionContract("server/migrations");
  assert.equal(c.files.length, 28);
  assert.equal(c.manifest.contractVersion, 11);
  assert.equal(Object.keys(c.migrationCatalogs).length, 12);
  assert.ok(c.migrationCatalogs["0025"]);
  for (const name of ["bootstrap.sql", "identity-overlay.sql"]) {
    const text = await stagingFile(name);
    assert.ok(text.includes(STAGING.projectRef));
    assert.ok(
      !text.includes(STAGING.productionRef) &&
        !text.includes("jlladwdqdillryyfvndo"),
    );
    if (name === "identity-overlay.sql")
      assert.ok(text.includes(STAGING.databaseId));
  }
  const ca = { mode: "verify-full" as const, caFile: STAGING.caFile };
  assert.ok(databaseSslOptions(ca, STAGING.caSha256));
  assert.throws(() => databaseSslOptions(ca, "a".repeat(64)));
  assert.throws(() =>
    databaseSslOptions({ mode: "disable" }, STAGING.caSha256),
  );
});
test("Runtime and operator cannot change the approved endpoint or use each other's roles", () => {
  const runtime = url("budograph_runtime"),
    owner = url("postgres");
  validateRuntimeConnection(runtime, expected);
  stagingOwnerTarget(owner, STAGING.host);
  assert.throws(() => validateRuntimeConnection(owner, expected));
  assert.throws(() => stagingOwnerTarget(runtime, STAGING.host));
  for (const ref of [
    STAGING.productionRef,
    "jlladwdqdillryyfvndo",
    "differentprojectabcd",
  ]) {
    assert.throws(() => assertStagingIdentity(ref, STAGING.databaseId));
    assert.throws(() =>
      validateRuntimeConnection(url("budograph_runtime", ref), expected),
    );
    assert.throws(() => stagingOwnerTarget(url("postgres", ref), STAGING.host));
  }
  for (const suffix of ["?sslmode=disable", "#", "?", "?host=localhost", "/"]) {
    assert.throws(() => validateRuntimeConnection(runtime + suffix, expected));
    assert.throws(() => stagingOwnerTarget(owner + suffix, STAGING.host));
  }
  assert.throws(() =>
    readProductionDatabaseIdentity({
      ...env,
      EXPECTED_DATABASE_ID: "bce50118-4829-42e0-86cd-1cb41de8b1ba",
    }),
  );
  const other =
    STAGING.host === "aws-9999-eu-central-1.pooler.supabase.com"
      ? "aws-9998-eu-central-1.pooler.supabase.com"
      : "aws-9999-eu-central-1.pooler.supabase.com";
  assert.throws(() =>
    stagingOwnerTarget(url("postgres", STAGING.projectRef, other), other),
  );
  assert.throws(() =>
    validateRuntimeConnection(runtime.replace(":5432", ":6543"), expected),
  );
});
test("Render rejects incomplete bindings, wrong service mode and security flags", () => {
  const v = {
    ...env,
    WEB_CONCURRENCY: "1",
    DATABASE_TLS_MODE: "verify-full",
    DATABASE_TLS_CA_FILE: STAGING.caFile,
    PUBLIC_APP_URL: STAGING.origin,
    BETTER_AUTH_URL: STAGING.origin,
    BUDOGRAPH_MAINTENANCE: "false",
    EMAIL_MODE: "resend",
    SERVE_FRONTEND: "true",
    REMINDER_WORKER_ENABLED: "false",
    BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "false",
    BUDOGRAPH_PUBLIC_SIGNUP_ENABLED: "false",
    EMAIL_CLEANUP_PAUSED: "false",
    EMAIL_DISPATCH_PAUSED: "false",
  };
  // Match the exact public D3 setting, including the final "m" in ".pem".
  const blueprint = readFileSync("render.staging-d3.yaml", "utf8");
  const path = /- key: DATABASE_TLS_CA_FILE\r?\n\s+value: (\S+)/.exec(
    blueprint,
  )?.[1];
  assert.equal(path, "server/staging/fresh-ca.pem");
  assert.equal(resolve(path), STAGING.caFile);
  const onRender = { ...v, RENDER: "true" };
  assert.throws(
    () =>
      assertCleanDeployment({
        ...onRender,
        DATABASE_TLS_CA_FILE: path.slice(0, -1),
      }),
    /\[D3-A07\]$/,
  );
  // A correct file passes A07, but a missing Render identity must still fail.
  assert.throws(
    () => assertCleanDeployment({ ...onRender, DATABASE_TLS_CA_FILE: path }),
    STAGING.offline ? /\[D3-B01\]$/ : /\[D3-B03\]$/,
  );
  if (STAGING.offline) assert.doesNotThrow(() => assertCleanDeployment(v));
  else assert.throws(() => assertCleanDeployment(v));
  assert.throws(() =>
    assertCleanDeployment({
      ...v,
      RENDER: "true",
      RENDER_SERVICE_ID: STAGING.service,
    }),
  );
  assert.throws(() =>
    assertCleanDeployment({
      ...v,
      BUDOGRAPH_DEPLOYMENT_ENV: "production",
      RENDER_SERVICE_ID: STAGING.service,
    }),
  );
  for (const k of [
    "BUDOGRAPH_PUBLIC_SIGNUP_ENABLED",
    "BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED",
    "REMINDER_WORKER_ENABLED",
    "BUDOGRAPH_MAINTENANCE",
  ])
    assert.throws(() => assertCleanDeployment({ ...v, [k]: "true" }));
});
