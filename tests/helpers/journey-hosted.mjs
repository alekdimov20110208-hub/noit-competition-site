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
import {
  prepareController,
  createHostedPilot,
} from "../../server/src/participant-portal/hosted.ts";
import { createParticipantPortalService } from "../../server/src/participant-portal/service.ts";
import { createSeminarService } from "../../server/src/seminar/service.ts";
import { STAGING } from "../../server/src/staging/target.ts";
import { pilotProfile } from "../../server/src/participant-portal/profile.ts";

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
export function renderInputs(receipt, operations, window) {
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
    BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: window ? "true" : "false",
    ...(window
      ? {
          BUDOGRAPH_PORTAL_PROFILE: pilotProfile,
          BUDOGRAPH_PORTAL_WINDOW: window,
        }
      : {}),
    BUDOGRAPH_PUBLIC_SIGNUP_ENABLED: "false",
    EMAIL_CLEANUP_PAUSED: "false",
    EMAIL_DISPATCH_PAUSED: "false",
    EMAIL_FROM: "journey@example.invalid",
    RESEND_API_KEY: "re_" + randomBytes(20).toString("hex"),
  };
}

async function legacyApplication(pool, operational, emailTasks, safeLog) {
  // A local, independently rebuilt copy of the exact accepted f649 parent.
  // Never import an application path from an environment variable or an URL.
  const baseline = existsSync(resolve("../baseline/app"))
    ? resolve("../baseline/app")
    : resolve("../../baseline/app");
  assert.equal(realpathSync(baseline), baseline);
  const receipt = JSON.parse(
    readFileSync(resolve(baseline, "server/dist/release.json"), "utf8"),
  );
  assert.deepEqual(receipt, {
    baseCommit: "f649b9f10b8d4e23fd4ebd27a3422b234d1b7205",
    workingTreeModified: false,
    sourceSha256:
      "b6ad93406d3d0b4e2142bc8e329d6d82f308d367da0f6acf97cd813469d2d7a8",
    node: "v24.16.0",
    packageManager: "pnpm@11.9.0",
  });
  const input = renderInputs(receipt, operational);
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
  assertCleanDeployment(input);
  const config = readServerEnv(input);
  assert(!config.participantPortalEnabled && !config.publicSignupEnabled);
  const { emailOperations, ...services } = compose(
    pool,
    config,
    emailTasks,
    safeLog,
    true,
    readDeploymentEnv(input),
  );
  assert(
    emailOperations &&
      !services.participantPortal &&
      !services.portalController &&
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
  window,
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
    assert(!window);
    return legacyApplication(pool, operational, emailTasks, safeLog);
  }
  let runtime,
    makeApp = createApp;
  if (compiled) {
    const receipt = JSON.parse(
      readFileSync(resolve("server/dist/release.json"), "utf8"),
    );
    assert.equal(receipt.workingTreeModified, false);
    const env = renderInputs(receipt, operational, window);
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
    const release = Object.freeze({
      commit: "local-precommit",
      source: "local-precommit",
      origin: STAGING.origin,
      window,
    });
    const key = config.operations.hmacKey;
    runtime.portalController = {
      origin: release.origin,
      prepare: prepareController(pool, release, key),
    };
    if (window) {
      const pilot = createHostedPilot(pool, release, key);
      const service = (scope) =>
        createParticipantPortalService(pool, {
          publicAppUrl: release.origin,
          hmacKey: key,
          trustedNetwork: true,
          pilot: scope,
        });
      runtime.participantPortal = {
        origin: release.origin,
        service: service(pilot.admin),
        hosted: {
          pilot,
          participant: (event, pass) => service(pilot.authorize(event, pass)),
        },
      };
      runtime.seminar = createSeminarService(pool, pilot.admin.guard);
    }
  }
  assert.equal(!!runtime.participantPortal, !!window);
  assert(
    runtime.portalController &&
      runtime.authentication.emailEnabled &&
      !runtime.authentication.publicSignup,
  );
  const { emailOperations, ...services } = runtime;
  assert(emailOperations && typeof emailOperations.dispatch === "function");
  if (window) {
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
    Boolean(services.participantPortal?.hosted) === Boolean(window) &&
      !!services.portalController &&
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
    if (window)
      for (const [tag, change] of [
        ["host", { host: "unrelated.invalid" }],
        ["origin", { origin: "https://another.invalid" }],
        ["downgrade", { origin: "http://" + goodHost }],
        ["cross-site", { "sec-fetch-site": "cross-site" }],
        ["another-subdomain", { "sec-fetch-site": "same-site" }],
        ["header", { "x-budograph-portal": "0" }],
      ]) {
        for (const action of ["access/pass", "admin/availability", "window"]) {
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
            r.statusCode ===
              (tag === "header" && action !== "window" ? 400 : 403) &&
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
