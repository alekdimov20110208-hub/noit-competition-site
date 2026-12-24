// SPDX-License-Identifier: GPL-3.0-only
export type PortalMode = "OFF" | "LOCAL" | "D3_PERMANENT";
type Environment = Readonly<Record<string, string | undefined>>;

// A mode is not authorization. Only assertCleanDeployment can issue the
// runtime's verified release after checking the target and the build receipt.
export function portalMode(env: Environment): PortalMode | null {
  const keys = Object.keys(env);
  if (
    keys.some(
      (k) =>
        /^BUDOGRAPH_PORTAL_/i.test(k) ||
        (/^BUDOGRAPH_PARTICIPANT_PORTAL_/i.test(k) &&
          k !== "BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED"),
    )
  )
    return null;
  const flag = env.BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED;
  if (flag === undefined || flag === "false") return "OFF";
  if (flag !== "true" || keys.some((k) => /^VERCEL(?:_|$)/i.test(k)))
    return null;
  if (
    env.BUDOGRAPH_DEPLOYMENT_ENV === "staging" &&
    env.NODE_ENV === "production" &&
    env.RENDER === "true" &&
    env.IS_PULL_REQUEST === "false" &&
    !env.TRUSTED_PROXY_IPS
  )
    return "D3_PERMANENT";
  if (
    !keys.some((k) => /^RENDER(?:_|$)/i.test(k)) &&
    env.BUDOGRAPH_DEPLOYMENT_ENV === undefined &&
    ["test", "development"].includes(env.NODE_ENV ?? "development") &&
    ["127.0.0.1", "localhost", "::1"].includes(env.HOST ?? "127.0.0.1")
  )
    return "LOCAL";
  return null;
}

export interface PortalRelease {
  readonly commit: string;
  readonly source: string;
  readonly origin: string;
  readonly mode: "OFF" | "D3_PERMANENT";
}
