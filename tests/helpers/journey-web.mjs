// SPDX-License-Identifier: GPL-3.0-only
// A stop and subsequent launch of this worker replace the entire web process.
import { createServer } from "node:https";
import { Socket } from "node:net";
import { proxy, hostedApp } from "./journey-hosted.mjs";
import { resolve } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import { host, runtime } from "./journey-database.mjs";
import { readServerEnv } from "../../server/src/config/env.ts";
import { readDeploymentEnv } from "../../server/src/config/deployment.ts";
import { createEmailTasks } from "../../server/src/email/service.ts";
import { createApp } from "../../server/src/app.ts";
import { createApplicationServices } from "../../server/src/runtime.ts";
import { createAuth } from "../../server/src/auth/auth.ts";
import { provisionDevelopmentAccounts } from "../../server/src/auth/development-accounts.ts";

if (
  !process.send ||
  process.env.NODE_ENV !== "development" ||
  process.env.HOST !== host ||
  process.env.BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED !== "true" ||
  process.env.BUDOGRAPH_DEPLOYMENT_ENV
)
  throw Error("Local test worker only");
const peak = { leases: 0, waiting: 0, acquired: 0 };
let pool,
  web,
  app,
  phase = "fixture",
  emailTasks,
  logCount = 0,
  outside = 0;
process.on("disconnect", () => {
  if (web?.listening) process.exit(1);
});
try {
  const [
    {
      target,
      web: tls,
      port,
      operational,
      accounts,
      enabled,
      historicalReference,
      compiled,
      baseline,
    },
  ] = await once(process, "message");
  assert(target.host === host && (!port || Number.isInteger(port)));
  const hosted = target.stagingCatalog === true;
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0] : args;
    const dest = typeof first[0] === "object" ? first[0].host : first[1];
    if (dest !== host) {
      outside++;
      throw Error("Non-local socket refused");
    }
    return connect.apply(this, args);
  };
  // Deny all outbound HTTP from Better Auth and application integrations.
  globalThis.fetch = async () => {
    outside++;
    throw Error("Offline test worker");
  };
  let origin;
  web = createServer({ ...tls, minVersion: "TLSv1.2" }, (req, res) => {
    if (
      !app ||
      req.socket.remoteAddress !== host ||
      req.headers.host !== origin.slice(8)
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (hosted) return proxy(req, res, origin, app.server.address());
    app.routing(req, res);
  });
  web.listen(port, host);
  await once(web, "listening");
  const address = web.address();
  assert.equal(address.address, host);
  origin = "https://" + host + ":" + address.port;
  phase = "configuration";
  const values = {
    ...process.env,
    ...operational,
    PORT: String(address.port),
    BETTER_AUTH_URL: origin,
    PUBLIC_APP_URL: origin,
    DATABASE_URL:
      "postgresql://budograph_runtime:" +
      encodeURIComponent(target.runtimePassword) +
      "@" +
      host +
      ":" +
      target.port +
      "/postgres",
    DATABASE_TLS_MODE: "verify-full",
    DATABASE_TLS_CA_FILE: target.caFile,
    EMAIL_MODE: "disabled",
    SERVE_FRONTEND: "true",
    REMINDER_WORKER_ENABLED: "false",
    BUDOGRAPH_PUBLIC_SIGNUP_ENABLED: "false",
  };
  const config = readServerEnv(values);
  const deployment = readDeploymentEnv(values);
  assert(
    config.participantPortalEnabled &&
      !config.publicSignupEnabled &&
      config.operations &&
      config.emailMode === "disabled" &&
      !deployment.production &&
      !deployment.reminderWorkerEnabled,
  );
  phase = "schema";
  pool = await runtime(target);
  pool.on("acquire", () => {
    peak.leases = Math.max(peak.leases, pool.totalCount);
    peak.waiting = Math.max(peak.waiting, pool.waitingCount);
    peak.acquired++;
  });
  phase = "account fixture";
  if (accounts) {
    const inbox = [];
    const auth = createAuth(pool, config, {
      developmentProvisioning: true,
      ...(hosted
        ? {
            email: {
              enabled: true,
              async send(message) {
                assert(
                  message.kind === "verification" &&
                    message.to.endsWith("@example.invalid"),
                );
                const url = new URL(message.url);
                assert.equal(url.origin, origin);
                assert.equal(url.pathname, "/api/auth/verify-email");
                inbox.push(url.searchParams.get("token"));
              },
            },
            emailTasks: { submit: (run) => run() },
          }
        : {}),
    });
    const results = await provisionDevelopmentAccounts(pool, auth, accounts);
    if (hosted) {
      phase = "fixture-verification";
      assert.equal(inbox.length, accounts.length);
      for (const token of inbox) {
        assert(token);
        await auth.api.verifyEmail({ query: { token } });
      }
      inbox.length = 0;
      const verified = await pool.query(
        'SELECT count(*)::int n FROM public."user" WHERE "emailVerified" AND active',
      );
      assert.equal(verified.rows[0].n, accounts.length);
    }
    assert(
      results.length === accounts.length &&
        results.every((r) => r.result === "created"),
    );
  }
  phase = "services";
  const guardChecks = [];
  emailTasks = createEmailTasks();
  if (hosted) {
    // The local-only organizer fixture is finished. Do not let the
    // development switch affect the original seminar service's default.
    process.env.BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED = "false";
    app = await hostedApp({
      guardChecks,
      baseline,
      pool,
      enabled,
      historicalReference,
      compiled,
      config,
      operational,
      emailTasks,
      safeLog: () => logCount++,
    });
    await app.listen({ host, port: 0 });
    assert.equal(app.server.address().address, host);
  } else {
    const { emailOperations, ...services } = createApplicationServices(
      pool,
      config,
      emailTasks,
      () => logCount++,
      true,
      deployment,
    );
    assert(
      !emailOperations &&
        !services.authentication.publicSignup &&
        services.participantPortal &&
        !services.authentication.emailEnabled,
    );
    app = createApp({
      production: deployment.production,
      maintenanceMode: deployment.maintenanceMode,
      trustedProxyIps: deployment.trustedProxyIps,
      frontendRoot: resolve("dist"),
      ...services,
      logger: false,
    });
  }
  await app.ready();
  process.send({
    ok: true,
    origin,
    pid: process.pid,
    hosted,
    compiled: !!compiled,
    baseline: !!baseline,
    enabled: !hosted || enabled,
    guardChecks,
  });
  const [command] = await once(process, "message");
  assert.equal(command, "close");
} catch (e) {
  process.send({
    ok: false,
    phase,
    code: /^[A-Z0-9_]{3,48}$/.test(e?.code) ? e.code : undefined,
    frames: String(e?.stack)
      .split("\n")
      .slice(1)
      .flatMap((l) => l.match(/[\w-]+\.(?:mjs|ts|js):\d+:\d+/g) ?? [])
      .slice(0, 5),
  });
  process.exitCode = 1;
} finally {
  if (web?.listening) {
    const closed = once(web, "close");
    web.close();
    web.closeAllConnections();
    await closed;
  }
  if (app) await app.close();
  if (emailTasks) await emailTasks.drain();
  if (pool) await pool.end();
  if (process.connected) {
    process.send({ closed: true, logCount, outside, peak });
    process.disconnect();
  }
}
