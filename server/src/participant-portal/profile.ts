// SPDX-License-Identifier: GPL-3.0-only
import { createHash, timingSafeEqual } from "node:crypto";
import { privateIdentifier } from "../operations/crypto.ts";

export const pilotProfile = "d3-aikido-synthetic-v1";
export const pilotDuration = 4 * 60 * 60 * 1000;
const format = /^([1-9]\d{12})\.([a-f0-9]{64})\.([a-f0-9]{64})$/;
export type PortalMode = "OFF" | "LOCAL" | "D3";
type Environment = Readonly<Record<string, string | undefined>>;

// A shape check is not a deployment approval. The clean D3 contract, the
// runtime lease, schema verification and the live controlling session are
// independent requirements. Never infer a local profile from a hosted label.
export function portalMode(env: Environment): PortalMode | null {
  const flag = env.BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED;
  const profile = env.BUDOGRAPH_PORTAL_PROFILE;
  const window = env.BUDOGRAPH_PORTAL_WINDOW;
  const extras = profile !== undefined || window !== undefined;
  if (
    Object.keys(env).some(
      (k) =>
        k.startsWith("BUDOGRAPH_PORTAL_") &&
        k !== "BUDOGRAPH_PORTAL_PROFILE" &&
        k !== "BUDOGRAPH_PORTAL_WINDOW",
    )
  )
    return null;
  if (flag === undefined || flag === "false") return extras ? null : "OFF";
  if (flag !== "true") return null;
  if (
    env.BUDOGRAPH_DEPLOYMENT_ENV === "staging" &&
    env.NODE_ENV === "production" &&
    profile === pilotProfile &&
    window &&
    format.test(window) &&
    !env.TRUSTED_PROXY_IPS
  )
    return "D3";
  if (
    !extras &&
    !Object.keys(env).some((k) => k === "RENDER" || k.startsWith("RENDER_")) &&
    env.BUDOGRAPH_DEPLOYMENT_ENV === undefined &&
    ["test", "development"].includes(env.NODE_ENV ?? "development") &&
    ["127.0.0.1", "localhost", "::1"].includes(env.HOST ?? "127.0.0.1")
  )
    return "LOCAL";
  return null;
}

export interface PilotRelease {
  readonly commit: string;
  readonly source: string;
  readonly origin: string;
  readonly window?: string;
}
function prefix(release: PilotRelease, issued: number) {
  return (
    JSON.stringify([
      pilotProfile,
      release.origin,
      release.commit,
      release.source,
      issued,
    ]) + ":"
  );
}
export function matchesMac(expected: string, actual: string) {
  return (
    /^[a-f0-9]{64}$/.test(actual) &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
  );
}

// This signed reference cannot be used to log in. It carries neither the
// Better Auth cookie nor the user's id. Issuance alone enables nothing.
export function issueWindow(
  release: PilotRelease,
  key: string,
  sessionId: string,
) {
  const issued = Date.now();
  const context = prefix(release, issued);
  const digest = createHash("sha256")
    .update(context + sessionId)
    .digest("hex");
  const mac = privateIdentifier(key, "portal-window-v1", context + digest);
  return {
    authorization: [issued, digest, mac].join("."),
    expiresAt: new Date(issued + pilotDuration).toISOString(),
  };
}

export function readWindow(release: PilotRelease, key: string) {
  const parts = format.exec(release.window ?? "");
  if (!parts) return null;
  const issued = Number(parts[1]);
  const context = prefix(release, issued);
  const digest = parts[2]!;
  if (
    !matchesMac(
      privateIdentifier(key, "portal-window-v1", context + digest),
      parts[3]!,
    )
  )
    return null;
  return Object.freeze({
    context,
    digest,
    issued,
    expires: issued + pilotDuration,
  });
}
