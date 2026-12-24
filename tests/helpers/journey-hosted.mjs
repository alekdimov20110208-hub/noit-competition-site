// SPDX-License-Identifier: GPL-3.0-only
// Test-only reverse proxy + local fixture composition. Physical traffic is
// always HTTPS loopback → HTTP loopback → PG17 loopback (mutual TLS).
import assert from "node:assert/strict";
import { request } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createApp } from "../../server/src/app.ts";
import { createApplicationServices } from "../../server/src/runtime.ts";
import { createHostedPortal } from "../../server/src/participant-portal/hosted.ts";
import { createParticipantPortalService } from "../../server/src/participant-portal/service.ts";
import { createSeminarService } from "../../server/src/seminar/service.ts";
import { STAGING } from "../../server/src/staging/target.ts";

const host = "127.0.0.1";
export function proxy(req, res, origin, upstream) {
  const headers = { ...req.headers, host: new URL(STAGING.origin).host };
  if (headers.origin === origin) headers.origin = STAGING.origin;
  headers["x-forwarded-for"] = [headers["x-forwarded-for"], host]
    .filter(Boolean)
    .join(", ");
  headers["x-forwarded-proto"] = "https";
  assert(upstream?.address === host && upstream.port > 0);
  const transport = request(
    { host, port: upstream.port, path: req.url, method: req.method, headers },
    (result) => {
      res.writeHead(result.statusCode, result.headers);
      result.on("error", () => res.destroy());
      result.pipe(res);
    },
  );
  transport.on("error", () => res.destroy());
  req.on("aborted", () => transport.destroy());
  req.pipe(transport);
}

// Production startup contract tested only with a real, independent clean
// release. The syntactic DB input is never passed to pg. The only pool passed
// to the actual compiled entry functions has the verified local nonce.
export function renderInputs(receipt, operations, enabled = false) {
  assert.equal(typeof receipt.workingTreeModified, "boolean");
  assert.match(receipt.baseCommit, /^[0-9a-f]{40}$/);
  assert.match(receipt.sourceSha256, /^[0-9a-f]{64}$/);
  const inertPassword = randomBytes(24).toString("hex");
  return {
    ...operations,
    NODE_ENV: "production",
    HOST: "0.0.0.0",
    PORT: "10000",
    EXPECTED_SUPABASE_PROJECT_REF: STAGING.projectRef,
    EXPECTED_DATABASE_HOST: STAGING.host,
    EXPECTED_DATABASE_ID: STAGING.databaseId,
    BUDOGRAPH_DEPLOYMENT_ENV: "staging",
    DATABASE_TLS_MODE: "verify-full",
    DATABASE_TLS_CA_FILE: "server/staging/fresh-ca.pem",
    DATABASE_URL:
      "postgresql://budograph_runtime." +
      STAGING.projectRef +
      ":" +
      inertPassword +
      "@" +
      STAGING.host +
      ":5432/postgres",
    PUBLIC_APP_URL: STAGING.origin,
    BETTER_AUTH_URL: STAGING.origin,
    WEB_CONCURRENCY: "1",
    RENDER: "true",
    IS_PULL_REQUEST: "false",
    RENDER_EXTERNAL_URL: STAGING.origin,
    RENDER_SERVICE_ID: STAGING.service,
    RENDER_GIT_REPO_SLUG: "alekdimov20110208-hub/noit-competition-site",
    RENDER_GIT_BRANCH: "staging/render-free-d2-2",
    RENDER_GIT_COMMIT: receipt.baseCommit,
    BUDOGRAPH_EXPECTED_COMMIT: receipt.baseCommit,
    BUDOGRAPH_EXPECTED_SOURCE_SHA256: receipt.sourceSha256,
    BUDOGRAPH_MAINTENANCE: "false",
    EMAIL_MODE: "resend",
    SERVE_FRONTEND: "true",
    REMINDER_WORKER_ENABLED: "false",
    BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: enabled ? "true" : "false",
    BUDOGRAPH_PUBLIC_SIGNUP_ENABLED: "false",
    EMAIL_CLEANUP_PAUSED: "false",
    EMAIL_DISPATCH_PAUSED: "false",
    EMAIL_FROM: "journey@example.invalid",
    RESEND_API_KEY: "re_" + randomBytes(20).toString("hex"),
  };
}

async function legacyApplication(
  pool,
  operational,
  emailTasks,
  safeLog,
  historicalReference,
) {
  // A local, digest-verified copy of the accepted PH02 build.
  // Never import an application path from an environment variable or an URL.
  const baseline = existsSync(resolve("../baseline/app"))
    ? resolve("../baseline/app")
    : resolve("../../baseline/app");
  assert.equal(realpathSync(baseline), baseline);
  const receipt = JSON.parse(
    readFileSync(resolve(baseline, "server/dist/release.json"), "utf8"),
  );
  assert.deepEqual(receipt, {
    baseCommit: "149b18b61177156e7c5b6a0e98c79182cf56d172",
    workingTreeModified: false,
    sourceSha256:
      "1cc919d16690215189feab722a179425b7c35bd3c85abda04b1cb24123e931ab",
    node: "v24.16.0",
    packageManager: "pnpm@11.9.0",
  });
  const input = renderInputs(
    receipt,
    operational,
    Boolean(historicalReference),
  );
  if (historicalReference) {
    input.BUDOGRAPH_PORTAL_PROFILE = "d3-aikido-synthetic-v1";
    input.BUDOGRAPH_PORTAL_WINDOW = historicalReference;
  }
  input.DATABASE_TLS_CA_FILE = resolve(baseline, "server/staging/fresh-ca.pem");
  const load = (module) =>
    import(
      pathToFileURL(resolve(baseline, "server/dist/src", module + ".js")).href
    );
  const { assertCleanDeployment } = await load("staging/deployment");
  const { readServerEnv } = await load("config/env");
  const { readDeploymentEnv } = await load("config/deployment");
  const { createApplicationServices: compose } = await load("runtime");
  const { createApp: makeApp } = await load("app");
  const release = assertCleanDeployment(input);
  const config = readServerEnv(input);
  assert(
    config.participantPortalEnabled === Boolean(historicalReference) &&
      !config.publicSignupEnabled,
  );
  const { emailOperations, ...services } = compose(
    pool,
    config,
    emailTasks,
    safeLog,
    true,
    { ...readDeploymentEnv(input), release },
  );
  assert(
    emailOperations &&
      !!services.participantPortal === Boolean(historicalReference) &&
      !!services.portalController &&
      !services.authentication.publicSignup,
  );
  return makeApp({
    production: true,
    trustedProxyIps: [],
    frontendRoot: resolve(baseline, "dist"),
    ...services,
    logger: false,
  });
}

export async function hostedApp({
  guardChecks,
  baseline = false,
  pool,
  enabled,
  historicalReference,
  compiled,
  config,
  operational,
  emailTasks,
  safeLog,
}) {
  assert.equal(
    (await pool.query("SELECT inet_server_addr()::text addr")).rows[0].addr,
    host + "/32",
  );
  if (baseline) {
    assert(!enabled || historicalReference);
    return legacyApplication(
      pool,
      operational,
      emailTasks,
      safeLog,
      historicalReference,
    );
  }
  let runtime,
    makeApp = createApp;
  if (compiled) {
    const receipt = JSON.parse(
      readFileSync(resolve("server/dist/release.json"), "utf8"),
    );
    assert.equal(receipt.workingTreeModified, false);
    const env = renderInputs(receipt, operational, enabled);
    const { readServerEnv } =
      await import("../../server/dist/src/config/env.js");
    const { assertCleanDeployment } =
      await import("../../server/dist/src/staging/deployment.js");
    const { readDeploymentEnv } =
      await import("../../server/dist/src/config/deployment.js");
    const { createApplicationServices: compose } =
      await import("../../server/dist/src/runtime.js");
    const saved = readServerEnv(env);
    const release = assertCleanDeployment(env);
    assert(
      release &&
        release.commit === receipt.baseCommit &&
        release.source === receipt.sourceSha256,
    );
    runtime = compose(pool, saved, emailTasks, safeLog, true, {
      ...readDeploymentEnv(env),
      release,
    });
    makeApp = (await import("../../server/dist/src/app.js")).createApp;
  } else {
    // Pre-commit subsystem integration, with no build receipt or claim of
    // passing the deployment guard. No test branch exists in the server.
    const options = {
      ...config,
      nodeEnv: "production",
      emailMode: "resend",
      participantPortalEnabled: false,
      publicAppUrl: STAGING.origin,
      betterAuthUrl: STAGING.origin,
      emailFrom: "journey@example.invalid",
      resendApiKey: "re_" + randomBytes(20).toString("hex"),
    };
    runtime = createApplicationServices(
      pool,
      options,
      emailTasks,
      safeLog,
      true,
    );
    if (enabled) {
      const key = config.operations.hmacKey;
      const hosted = createHostedPortal(
        {
          commit: "local-precommit",
          source: "local-precommit",
          origin: STAGING.origin,
          mode: "D3_PERMANENT",
        },
        key,
      );
      runtime.participantPortal = {
        origin: STAGING.origin,
        service: createParticipantPortalService(pool, {
          publicAppUrl: STAGING.origin,
          hmacKey: key,
          trustedNetwork: true,
          hosted,
        }),
        hosted,
      };
      runtime.seminar = createSeminarService(pool, hosted.restoration);
    }
  }
  assert.equal(!!runtime.participantPortal, enabled);
  assert(
    !("portalController" in runtime) &&
      runtime.authentication.emailEnabled &&
      !runtime.authentication.publicSignup,
  );
  const { emailOperations, ...services } = runtime;
  assert(emailOperations && typeof emailOperations.dispatch === "function");
  if (enabled) {
    assert.throws(
      () =>
        makeApp({
          ...services,
          production: true,
          trustedProxyIps: ["127.0.0.1"],
        }),
      /Untrusted portal runtime/,
    );
    guardChecks.push("runtime.untrusted-proxy");
  }
  const app = makeApp({
    production: true,
    trustedProxyIps: [],
    frontendRoot: resolve("dist"),
    ...services,
    logger: false,
  });
  // Production auth asynchronously validates the existing schema. Wait for
  // initialization before measuring the requests themselves. No dummy pool,
  // mock authority, supplied private session or synthetic server response.
  const auth = services.authentication.auth;
  await auth.$context;
  await app.ready();
  const verify = (label, valid) => {
    assert(valid && !guardChecks.includes(label));
    guardChecks.push(label);
  };
  verify(
    "runtime.routes-bound",
    Boolean(services.participantPortal?.hosted) === enabled &&
      !("portalController" in services) &&
      !Object.hasOwn(services.authentication, "publicSignup") &&
      auth.options.emailAndPassword.disableSignUp === true &&
      auth.options.disabledPaths.includes("/sign-up/email") &&
      auth.options.advanced.database.validateSchema === true &&
      auth.options.emailAndPassword.requireEmailVerification === true,
  );
  let leases = 0;
  const count = () => {
    leases++;
  };
  pool.on("acquire", count);
  try {
    const goodHost = new URL(STAGING.origin).host;
    const validHeaders = {
      origin: STAGING.origin,
      host: goodHost,
      "sec-fetch-site": "same-origin",
      "x-budograph-portal": "1",
      "content-type": "application/json",
    };
    const registration = await app.inject({
      method: "GET",
      url: "/api/registration",
      headers: { host: goodHost },
    });
    verify(
      "runtime.public-signup-disabled",
      registration.statusCode === 200 && registration.json().enabled === false,
    );
    const denied = await app.inject({
      method: "POST",
      url: "/api/registration",
      headers: validHeaders,
      payload: {},
    });
    verify(
      "runtime.no-registration-handler",
      denied.statusCode === 404 && !denied.headers["set-cookie"],
    );
    for (const route of ["window", "admin/passes", "access/pass"]) {
      const r = await app.inject({
        method: "POST",
        url: "/api/events/" + randomUUID() + "/participant-portal/" + route,
        headers: validHeaders,
        payload: {},
      });
      verify(
        "removed." + route,
        r.statusCode === 404 && !r.headers["set-cookie"],
      );
    }
    if (enabled) {
      // Neither the first nor the last candidate is allowed to reach the database.
      const duplicate = await app.inject({
        method: "GET",
        url: "/api/events/" + randomUUID() + "/participant-portal/self",
        headers: {
          ...validHeaders,
          cookie:
            "__Host-bg_portal=" +
            "A".repeat(43) +
            "; __Host-bg_portal=" +
            "B".repeat(42) +
            "A",
        },
      });
      verify(
        "runtime.duplicate-session",
        duplicate.statusCode === 401 && !duplicate.headers["set-cookie"],
      );
    }
    if (enabled)
      for (const [tag, change] of [
        ["host", { host: "unrelated.invalid" }],
        ["origin", { origin: "https://another.invalid" }],
        ["downgrade", { origin: "http://" + goodHost }],
        ["cross-site", { "sec-fetch-site": "cross-site" }],
        ["another-subdomain", { "sec-fetch-site": "same-site" }],
        ["header", { "x-budograph-portal": "0" }],
      ]) {
        for (const action of [
          "access/exchange",
          "admin/availability",
          "access/start",
        ]) {
          const headers = {
            ...validHeaders,
            ...change,
            "x-forwarded-host": goodHost,
            "x-forwarded-proto": "https",
            "x-forwarded-for": "192.0.2.1",
          };
          const r = await app.inject({
            method: "POST",
            url:
              "/api/events/" + randomUUID() + "/participant-portal/" + action,
            headers,
            payload: {},
          });
          verify(
            "csrf." + tag + "." + action,
            r.statusCode === (tag === "header" ? 400 : 403) &&
              r.headers["cache-control"].includes("no-store") &&
              r.headers["referrer-policy"] === "no-referrer" &&
              !r.headers["set-cookie"],
          );
        }
      }
  } finally {
    pool.off("acquire", count);
  }
  verify("runtime.rejected-zero-acquisitions", leases === 0);
  return app;
}
