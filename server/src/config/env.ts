import { isIP } from "node:net";
import { EnvironmentError } from "./environment-error.ts";
import { portalMode, readWindow } from "../participant-portal/profile.ts";
import { assertCleanDeployment } from "../staging/deployment.ts";
import { readProductionDatabaseIdentity, validateRuntimeConnection } from "../db/identity.ts";
import {
  readOperationalSecrets,
  type OperationalSecrets,
} from "../operations/secrets.ts";

export type DatabaseTls =
  | { readonly mode: "disable" }
  | { readonly mode: "verify-full"; readonly caFile: string };

export interface DatabaseConfig {
  readonly nodeEnv: "development" | "test" | "production";
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string;
  readonly databaseTls: DatabaseTls;
}

export interface ServerConfig extends DatabaseConfig {
  readonly participantPortalEnabled?: boolean;
  readonly publicSignupEnabled?: boolean;
  readonly betterAuthSecret: string;
  readonly betterAuthUrl: string;
  readonly emailMode: "disabled" | "resend";
  readonly publicAppUrl: string;
  readonly emailFrom?: string;
  readonly resendApiKey?: string;
  readonly operations?: OperationalSecrets;
}

export { EnvironmentError } from "./environment-error.ts";

// Messages name the invalid field, never its potentially secret value.
export function readDatabaseEnv(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): DatabaseConfig {
  const nodeEnv = environment.NODE_ENV ?? "development";
  if (!["development", "test", "production"].includes(nodeEnv)) {
    throw new EnvironmentError(
      "NODE_ENV must be development, test, or production.",
    );
  }

  const host = environment.HOST ?? "127.0.0.1";
  const validHostname =
    host.length <= 253 &&
    host
      .split(".")
      .every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
  if (!isIP(host) && !validHostname) {
    throw new EnvironmentError("HOST must be an IP address or hostname.");
  }

  const rawPort = environment.PORT ?? "3001";
  const port = Number(rawPort);
  if (
    !/^\d+$/.test(rawPort) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new EnvironmentError("PORT must be an integer between 1 and 65535.");
  }

  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) {
    throw new EnvironmentError(
      "DATABASE_URL is required for server and database commands.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
    if (
      !["postgres:", "postgresql:"].includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.pathname.length <= 1 ||
      parsed.hash ||
      /\s/.test(databaseUrl) ||
      /REPLACE_/i.test(databaseUrl)
    ) {
      throw new Error("Invalid PostgreSQL URL");
    }
  } catch {
    throw new EnvironmentError(
      "DATABASE_URL must be a PostgreSQL URL with a host and database; replace example placeholders.",
    );
  }

  // pg parses URL query options after Pool options, potentially replacing ssl
  // or even the host. Keep one configuration authority and reject all overrides
  // before pg can parse them or read sslrootcert/sslkey files.
  if (parsed.search) {
    throw new EnvironmentError(
      "DATABASE_URL must not contain query options; configure TLS with DATABASE_TLS_MODE and DATABASE_TLS_CA_FILE.",
    );
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
    parsed.hostname.toLowerCase(),
  );
  const mode =
    environment.DATABASE_TLS_MODE ??
    (nodeEnv !== "production" && loopback ? "disable" : "verify-full");
  const caFile = environment.DATABASE_TLS_CA_FILE;
  let databaseTls: DatabaseTls;
  if (mode === "disable") {
    if (nodeEnv === "production" || !loopback || caFile !== undefined) {
      throw new EnvironmentError(
        "DATABASE_TLS_MODE=disable requires a non-production loopback database and no DATABASE_TLS_CA_FILE.",
      );
    }
    databaseTls = Object.freeze({ mode });
  } else if (mode === "verify-full") {
    if (
      !caFile ||
      !caFile.trim() ||
      caFile !== caFile.trim() ||
      caFile.length > 4096 ||
      caFile.includes("\0") ||
      /REPLACE_/i.test(caFile)
    ) {
      throw new EnvironmentError(
        "DATABASE_TLS_CA_FILE must name a trusted PEM CA file for verify-full TLS.",
      );
    }
    if (environment.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
      throw new EnvironmentError(
        "NODE_TLS_REJECT_UNAUTHORIZED must not disable certificate verification.",
      );
    }
    databaseTls = Object.freeze({ mode, caFile });
  } else {
    throw new EnvironmentError(
      "DATABASE_TLS_MODE must be verify-full or disable.",
    );
  }

  return Object.freeze({
    nodeEnv: nodeEnv as DatabaseConfig["nodeEnv"],
    host,
    port,
    databaseUrl,
    databaseTls,
  });
}

export function readServerEnv(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ServerConfig {
  const database = readDatabaseEnv(environment);
  const deployment = environment.BUDOGRAPH_DEPLOYMENT_ENV;
  if (
    deployment !== undefined &&
    !["production", "staging"].includes(deployment)
  )
    throw new EnvironmentError(
      "BUDOGRAPH_DEPLOYMENT_ENV must be production or staging when set.",
    );
  // Hosted deployment labels must retain production security, even with signup OFF.
  if (deployment !== undefined && database.nodeEnv !== "production")
    throw new EnvironmentError(
      "BUDOGRAPH_DEPLOYMENT_ENV requires NODE_ENV=production.",
    );
  const signup = environment.BUDOGRAPH_PUBLIC_SIGNUP_ENABLED ?? "false";
  const portal = environment.BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED ?? "false";
  const mode = portalMode(environment);
  if (!mode || (mode === "LOCAL" && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(database.databaseUrl).hostname)))
    throw new EnvironmentError("Participant Portal requires isolated local testing or explicit D3 approval.");
  const approved = mode === "D3" ? assertCleanDeployment(environment) : undefined;
  if (mode === "D3") {
    if (!approved?.window) throw new EnvironmentError("D3 approval unavailable.");
    validateRuntimeConnection(database.databaseUrl, readProductionDatabaseIdentity(environment));
  }
  if (
    !["true", "false"].includes(signup) ||
    (signup === "true" && database.nodeEnv === "production")
  )
    throw new EnvironmentError(
      "Public signup is local-only in D5-B1; the gate defaults to false.",
    );
  const betterAuthSecret = environment.BETTER_AUTH_SECRET;
  if (
    !betterAuthSecret ||
    betterAuthSecret.length < 32 ||
    betterAuthSecret.length > 512 ||
    /\s|REPLACE_|SYNTHETIC_|CHANGE_ME/i.test(betterAuthSecret) ||
    new Set(betterAuthSecret).size < 12
  ) {
    throw new EnvironmentError(
      "BETTER_AUTH_SECRET must be a high-entropy secret of at least 32 characters; replace example placeholders.",
    );
  }

  const betterAuthUrl = environment.BETTER_AUTH_URL;
  try {
    if (!betterAuthUrl) throw new Error("Missing auth URL");
    const url = new URL(betterAuthUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      /\s|REPLACE_/i.test(betterAuthUrl) ||
      (database.nodeEnv === "production" && url.protocol !== "https:")
    ) {
      throw new Error("Invalid auth URL");
    }
    const publicAppUrl = environment.PUBLIC_APP_URL ?? url.origin;
    const app = new URL(publicAppUrl);
    if (
      app.origin !== publicAppUrl.replace(/\/$/, "") ||
      app.username ||
      app.password ||
      (database.nodeEnv === "production" &&
        (app.protocol !== "https:" ||
          /(?:^|\.)localhost\.?$/i.test(app.hostname) ||
          isIP(app.hostname.replace(/^\[|\]$/g, "")) !== 0))
    )
      throw new EnvironmentError(
        "PUBLIC_APP_URL must be a trusted HTTP(S) origin; production requires a public HTTPS origin.",
      );
    if (
      !["http:", "https:"].includes(app.protocol) ||
      (database.nodeEnv === "production" && app.origin !== url.origin)
    )
      throw new EnvironmentError(
        "Production PUBLIC_APP_URL must match BETTER_AUTH_URL (same-origin deployment).",
      );
    if (mode === "LOCAL" && (app.protocol !== "https:" || app.origin !== url.origin ||
      !["127.0.0.1", "localhost", "[::1]"].includes(app.hostname)))
      throw new EnvironmentError("Participant Portal requires one trusted loopback HTTPS application/auth origin.");
    if (
      environment.BUDOGRAPH_DEPLOYMENT_ENV === "staging" &&
      (!/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:onrender\.com|vercel\.app)$/.test(
        app.origin,
      ) ||
        environment.REMINDER_WORKER_ENABLED !== "false")
    )
      throw new EnvironmentError(
        "Staging requires its exact HTTPS onrender.com or vercel.app origin and REMINDER_WORKER_ENABLED=false.",
      );
    const emailMode =
      environment.EMAIL_MODE ??
      (database.nodeEnv === "production" ? "resend" : "disabled");
    if (
      !["disabled", "resend"].includes(emailMode) ||
      (database.nodeEnv === "production" && emailMode !== "resend")
    )
      throw new EnvironmentError(
        "EMAIL_MODE must be disabled or resend; production requires resend.",
      );
    const emailFrom = environment.EMAIL_FROM;
    if (mode === "LOCAL" && emailMode !== "disabled")
      throw new EnvironmentError("Synthetic Participant Portal requires EMAIL_MODE=disabled.");
    const resendApiKey = environment.RESEND_API_KEY;
    if (
      emailMode === "resend" &&
      (!emailFrom ||
        !/^(?:BudoGraph <[a-z\d._+-]+@[a-z\d.-]+\.[a-z]{2,}>|[a-z\d._+-]+@[a-z\d.-]+\.[a-z]{2,})$/i.test(
          emailFrom,
        ) ||
        /[\r\n]|REPLACE_|resend\.dev/i.test(emailFrom) ||
        !resendApiKey ||
        !/^re_[a-z\d_-]{10,}$/i.test(resendApiKey) ||
        /REPLACE_/i.test(resendApiKey))
    )
      throw new EnvironmentError(
        "Resend mode requires valid EMAIL_FROM and RESEND_API_KEY; replace placeholders and verify the sending domain.",
      );
    let operations: OperationalSecrets | undefined;
    try {
      operations = readOperationalSecrets(
        environment,
        database.nodeEnv === "production",
      );
    } catch (error) {
      throw new EnvironmentError((error as Error).message);
    }
    if (mode === "D3" && (!operations || !approved || !readWindow(approved,operations.hmacKey)))
      throw new EnvironmentError("Invalid D3 pilot approval.");
    if (portal === "true" && !operations)
      throw new EnvironmentError("Participant Portal requires the existing validated shared-control secrets.");
    return Object.freeze({
      ...database,
      participantPortalEnabled: portal === "true",
      publicSignupEnabled: signup === "true",
      betterAuthSecret,
      betterAuthUrl: url.origin,
      publicAppUrl: app.origin,
      emailMode: emailMode as ServerConfig["emailMode"],
      ...(operations ? { operations } : {}),
      ...(emailMode === "resend" ? { emailFrom, resendApiKey } : {}),
    });
  } catch (error) {
    if (error instanceof EnvironmentError) throw error;
    throw new EnvironmentError(
      "BETTER_AUTH_URL must be an explicit HTTP(S) origin without credentials, query, fragment or path; production requires HTTPS.",
    );
  }
}
