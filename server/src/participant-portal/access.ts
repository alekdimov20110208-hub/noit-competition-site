// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomBytes } from "node:crypto";
import { accessPolicy } from "./policy.ts";
import { PortalError } from "./contracts.ts";

export type CredentialKind = "CODE" | "SESSION";

export function newPrivateSecret(): string {
  return randomBytes(accessPolicy.secretBytes).toString("base64url");
}

export function credentialDigest(kind: CredentialKind, eventId: string, value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value))
    throw new PortalError(401, "ACCESS_UNAVAILABLE");
  const secret = Buffer.from(value, "base64url");
  if (secret.length !== 32 || secret.toString("base64url") !== value)
    throw new PortalError(401, "ACCESS_UNAVAILABLE");
  const hash = createHash("sha256");
  for (const part of [Buffer.from(kind === "CODE" ? "portal-code-v1" : "portal-session-v1"), Buffer.from(eventId), secret]) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    hash.update(length).update(part);
  }
  return hash.digest("hex");
}

/** Reject duplicate cookies; do not choose an attacker-controlled spelling. */
export function participantCookie(header: string | undefined): string | null {
  const matches = (header ?? "").split(";").map(v => v.trim())
    .filter(v => v.startsWith(accessPolicy.cookieName + "="));
  return matches.length === 1 ? matches[0]!.slice(accessPolicy.cookieName.length + 1) : null;
}

export function sessionCookie(secret: string, maxAgeSeconds: number): string {
  return `${accessPolicy.cookieName}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

export function clearSessionCookie(): string { return sessionCookie("", 0); }
