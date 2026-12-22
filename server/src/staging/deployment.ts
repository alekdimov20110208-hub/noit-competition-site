import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EnvironmentError } from "../config/env.ts";
import { STAGING } from "./target.ts";

export function assertCleanDeployment(env: NodeJS.ProcessEnv = process.env) {
  const render =
    env.RENDER !== undefined ||
    env.RENDER_SERVICE_ID !== undefined ||
    env.RENDER_EXTERNAL_URL !== undefined;
  const d3 =
    env.RENDER_SERVICE_ID === STAGING.service ||
    env.RENDER_EXTERNAL_URL === STAGING.origin;
  const staging = env.BUDOGRAPH_DEPLOYMENT_ENV === "staging";
  if (!staging && !d3) return;
  const refuse = () => {
    throw new EnvironmentError(
      "Clean staging deployment contract refused before database access.",
    );
  };
  if (
    !staging ||
    env.NODE_ENV !== "production" ||
    env.EXPECTED_SUPABASE_PROJECT_REF !== STAGING.projectRef ||
    env.EXPECTED_DATABASE_ID !== STAGING.databaseId ||
    env.EXPECTED_DATABASE_HOST !== STAGING.host ||
    env.DATABASE_TLS_MODE !== "verify-full" ||
    resolve(env.DATABASE_TLS_CA_FILE ?? "") !== STAGING.caFile ||
    env.PUBLIC_APP_URL !== STAGING.origin ||
    env.BETTER_AUTH_URL !== STAGING.origin ||
    env.BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED !== "false" ||
    env.BUDOGRAPH_PUBLIC_SIGNUP_ENABLED !== "false" ||
    env.REMINDER_WORKER_ENABLED !== "false" ||
    env.EMAIL_MODE !== "resend" ||
    env.WEB_CONCURRENCY !== "1" ||
    env.SERVE_FRONTEND !== "true" ||
    env.BUDOGRAPH_MAINTENANCE !== "false" ||
    env.EMAIL_DISPATCH_PAUSED !== "false" ||
    env.EMAIL_CLEANUP_PAUSED !== "false" ||
    Object.keys(env).some((k) =>
      /^(?:PG|STAGING_|SUPABASE_|VITE_|DATABASE_(?:DIRECT|POOL)|NODE_TLS_REJECT_UNAUTHORIZED$|NODE_EXTRA_CA_CERTS$|NODE_OPTIONS$)/i.test(
        k,
      ),
    )
  )
    refuse();
  if (!render && STAGING.offline) return;
  if (
    STAGING.offline ||
    env.RENDER !== "true" ||
    env.RENDER_SERVICE_ID !== STAGING.service ||
    env.RENDER_EXTERNAL_URL !== STAGING.origin ||
    env.IS_PULL_REQUEST !== "false" ||
    env.RENDER_GIT_REPO_SLUG !==
      "alekdimov20110208-hub/noit-competition-site" ||
    env.RENDER_GIT_BRANCH !== "staging/render-free-d2-2" ||
    env.HOST !== "0.0.0.0" ||
    env.PORT !== "10000" ||
    !/^[0-9a-f]{40}$/.test(env.RENDER_GIT_COMMIT ?? "") ||
    env.RENDER_GIT_COMMIT !== env.BUDOGRAPH_EXPECTED_COMMIT ||
    !/^[0-9a-f]{64}$/.test(env.BUDOGRAPH_EXPECTED_SOURCE_SHA256 ?? "")
  )
    refuse();
  const receipt = JSON.parse(
    readFileSync(new URL("../../release.json", import.meta.url), "utf8"),
  );
  if (
    receipt.baseCommit !== env.RENDER_GIT_COMMIT ||
    receipt.workingTreeModified !== false ||
    receipt.sourceDistribution !== undefined ||
    receipt.sourceSha256 !== env.BUDOGRAPH_EXPECTED_SOURCE_SHA256 ||
    receipt.node !== "v24.16.0" ||
    receipt.packageManager !== "pnpm@11.9.0"
  )
    refuse();
}
