// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import { object, uuid, integer, choice, canonicalJson } from "./validation.ts";
import { PortalDomainError } from "./model.ts";

export class PortalError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly retryAfter?: number;
  constructor(statusCode: number, code: string, retryAfter?: number) {
    super(code); this.name = "PortalError";
    this.statusCode = statusCode; this.code = code; this.retryAfter = retryAfter;
  }
}

/** A positively rejected authenticated attempt, before execution. This is not
 * a receipt and never resolves an unknown earlier operation by absence. */
export interface ReviewNonapplication {
  outcome: "NOT_APPLIED"; operationKey: string; action: "PREPARE" | "REJECT";
  results: { requestId: string; revision: number; requestVersion: number;
    outcome: "NOT_APPLIED"; reasons: string[] }[];
}
export class ReviewNotAppliedError extends PortalError {
  readonly review: ReviewNonapplication;
  constructor(code: "STALE_SELECTION" | "STALE_REVIEW" | "PREVIEW_EXPIRED", review: ReviewNonapplication) {
    super(409,code); this.review=review;
  }
}

export type Availability = "OPEN" | "PAUSED" | "CLOSED";
export const operationKinds = ["INITIAL", "CORRECTION", "WITHDRAWAL", "CONFIGURE", "AVAILABILITY", "REFRESH", "LOGOUT", "REVOKE_ACCESS"] as const;
export type OperationKind = typeof operationKinds[number];
export type JsonObject = Record<string, unknown>;

export function admit<T>(work: () => T): T {
  try { return work(); }
  catch (error) {
    if (error instanceof PortalDomainError) throw new PortalError(400, "INVALID_INPUT");
    throw error;
  }
}

export function record(input: unknown, keys: readonly string[], required = keys): JsonObject {
  return admit(() => object(input, keys, "$", required));
}
export function businessId(input: unknown): string { return admit(() => uuid(input, "$")); }
export function revision(input: unknown): number { return admit(() => integer(input, 1, 2147483646, "$")); }
export function availability(input: unknown): Availability { return admit(() => choice(input, ["OPEN", "PAUSED", "CLOSED"] as const, "$")); }
export function operationKind(input: unknown): OperationKind { return admit(() => choice(input, operationKinds, "$")); }
export function boundedDto<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > 16384) throw new PortalError(503, "CONTROLS_UNAVAILABLE");
  return value;
}

/** Original normalized client intent; never a secret/current clock/source lookup. */
export function operationFingerprint(eventId: string, actor: string, kind: OperationKind, original: unknown): string {
  return createHash("sha256").update(canonicalJson(["portal-operation-v1", eventId, actor, kind, original])).digest("hex");
}

export interface AccessFact {
  requestId: string; requestVersion: number; codeId: string; codeVersion: number;
  sessionId: string; sessionVersion: number; expiresAt: string;
  absoluteExpiresAt: string; cookieExpiresAt: string; workflow: "DRAFT" | "PENDING" | "READY_FOR_CUTOVER" | "CLOSED";
  latestRevision: number | null;
  lastDecision?: "NONE" | "REJECTED" | "ACCEPTED" | "DUPLICATE" | "REMOVED";
  canResubmit?: boolean;
  pendingRevision?: number|null; participationVersion?: number|null; acceptedRevision?: number|null; participationStatus?: "ACTIVE"|"REMOVED"|null;
}
