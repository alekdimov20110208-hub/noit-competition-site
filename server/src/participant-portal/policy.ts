// SPDX-License-Identifier: GPL-3.0-only
import type { PortalPolicy } from "./model.ts";

/** Existing product limits shared by local and D3 seminars. No concurrency claim. */
export const intakePolicy: PortalPolicy = Object.freeze({
  maxActiveParticipants: 60, maxRequestRoots: 200, maxGroups: 2, maxSessions: 6,
  maxNonWithdrawalRevisions: 32, maxNameCodePoints: 120, maxNameBytes: 480,
  maxEmailChars: 254, maxExperienceCodePoints: 64, maxEquipmentItems: 8,
  maxEquipmentQuantity: 99, maxOtherLabelCodePoints: 32, maxInputBytes: 8192,
  maxBlockLabelCodePoints: 120, maxDisciplineKeyChars: 64, maxRevision: 2147483646,
});

export const accessPolicy = Object.freeze({
  cookieName: "__Host-bg_portal", secretBytes: 32, maxSessions: 5,
  codeDays: 90, eventEndDays: 7, draftHours: 24, submissionDays: 30,
  idleMinutes: 30, absoluteHours: 8, maxBodyBytes: 8192, maxDtoBytes: 16384,
});
