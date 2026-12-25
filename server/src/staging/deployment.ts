import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EnvironmentError } from "../config/environment-error.ts";
import { STAGING } from "./target.ts";

import { portalMode, type PortalRelease } from "../participant-portal/profile.ts";

const verified = new WeakSet<PortalRelease>();
export function verifiedD3(release: PortalRelease) {
  return verified.has(release);
}

export function assertCleanDeployment(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  return verifyDeployment(env, false);
}

// This release has no normal startup path. Never issue a runtime capability.
export function assertMaintenanceDeployment(): void {
  const release = verifyDeployment(process.env, true);
  if (release?.mode !== "D3_PERMANENT")
    throw new EnvironmentError("Maintenance requires verified D3.");
}

function verifyDeployment(env: Readonly<NodeJS.ProcessEnv>, maintenanceOnly: boolean) {
  const render =
    env.RENDER !== undefined ||
    env.RENDER_SERVICE_ID !== undefined ||
    env.RENDER_EXTERNAL_URL !== undefined;
  const d3 =
    env.RENDER_SERVICE_ID === STAGING.service ||
    env.RENDER_EXTERNAL_URL === STAGING.origin;
  const staging = env.BUDOGRAPH_DEPLOYMENT_ENV === "staging";
  if (!staging && !d3) {
    if (env.NODE_ENV === "production" && portalMode(env) !== "OFF")
      throw new EnvironmentError("Portal deployment refused outside D3.");
    return;
  }
  // Keep the original short-circuit order. Only fixed codes may reach the log.
  const refuse = (code: string) => {
    throw new EnvironmentError(
      `Clean staging deployment contract refused before database access. [D3-${code}]`,
    );
  };
  if (!staging) refuse("A01");
  if (env.NODE_ENV !== "production") refuse("A02");
  if (env.EXPECTED_SUPABASE_PROJECT_REF !== STAGING.projectRef) refuse("A03");
  if (env.EXPECTED_DATABASE_ID !== STAGING.databaseId) refuse("A04");
  if (env.EXPECTED_DATABASE_HOST !== STAGING.host) refuse("A05");
  if (env.DATABASE_TLS_MODE !== "verify-full") refuse("A06");
  if (resolve(env.DATABASE_TLS_CA_FILE ?? "") !== STAGING.caFile) refuse("A07");
  if (env.PUBLIC_APP_URL !== STAGING.origin) refuse("A08");
  if (env.BETTER_AUTH_URL !== STAGING.origin) refuse("A09");
  const mode = portalMode(env);
  if (!(mode === "OFF" && env.BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED === "false") &&
      !(mode === "D3_PERMANENT" && !STAGING.offline && render)) refuse("A10");
  if (env.BUDOGRAPH_PUBLIC_SIGNUP_ENABLED !== "false") refuse("A11");
  if (env.REMINDER_WORKER_ENABLED !== "false") refuse("A12");
  if (env.EMAIL_MODE !== "resend") refuse("A13");
  if (env.WEB_CONCURRENCY !== "1") refuse("A14");
  if (env.SERVE_FRONTEND !== "true") refuse("A15");
  if (env.BUDOGRAPH_MAINTENANCE !== (maintenanceOnly ? "true" : "false"))
    refuse("A16");
  if (env.EMAIL_DISPATCH_PAUSED !== "false") refuse("A17");
  if (env.EMAIL_CLEANUP_PAUSED !== "false") refuse("A18");
  if (
    Object.keys(env).some((k) =>
      /^(?:PG|STAGING_|SUPABASE_|VITE_|DATABASE_(?:DIRECT|POOL)|NODE_TLS_REJECT_UNAUTHORIZED$|NODE_EXTRA_CA_CERTS$|NODE_OPTIONS$)/i.test(
        k,
      ),
    )
  )
    refuse("A19");
  if (!render && STAGING.offline) return;
  if (STAGING.offline) refuse("B01");
  if (env.RENDER !== "true") refuse("B02");
  if (env.RENDER_SERVICE_ID !== STAGING.service) refuse("B03");
  if (env.RENDER_EXTERNAL_URL !== STAGING.origin) refuse("B04");
  if (env.IS_PULL_REQUEST !== "false") refuse("B05");
  if (
    env.RENDER_GIT_REPO_SLUG !== "alekdimov20110208-hub/noit-competition-site"
  )
    refuse("B06");
  if (env.RENDER_GIT_BRANCH !== "staging/render-free-d2-2") refuse("B07");
  if (env.HOST !== "0.0.0.0") refuse("B08");
  if (env.PORT !== "10000") refuse("B09");
  if (!/^[0-9a-f]{40}$/.test(env.RENDER_GIT_COMMIT ?? "")) refuse("B10");
  if (env.RENDER_GIT_COMMIT !== env.BUDOGRAPH_EXPECTED_COMMIT) refuse("B11");
  if (!/^[0-9a-f]{64}$/.test(env.BUDOGRAPH_EXPECTED_SOURCE_SHA256 ?? ""))
    refuse("B12");
  const receipt = JSON.parse(
    readFileSync(new URL("../../release.json", import.meta.url), "utf8"),
  );
  if (receipt.baseCommit !== env.RENDER_GIT_COMMIT) refuse("C01");
  if (receipt.workingTreeModified !== false) refuse("C02");
  if (receipt.sourceDistribution !== undefined) refuse("C03");
  if (receipt.sourceSha256 !== env.BUDOGRAPH_EXPECTED_SOURCE_SHA256)
    refuse("C04");
  if (receipt.node !== "v24.16.0") refuse("C05");
  if (receipt.packageManager !== "pnpm@11.9.0") refuse("C06");
  const release: PortalRelease = Object.freeze({
    origin: STAGING.origin,
    commit: env.RENDER_GIT_COMMIT!,
    source: env.BUDOGRAPH_EXPECTED_SOURCE_SHA256!,
    mode: mode === "D3_PERMANENT" ? mode : "OFF",
  });
  if (!maintenanceOnly) verified.add(release);
  return release;
}
