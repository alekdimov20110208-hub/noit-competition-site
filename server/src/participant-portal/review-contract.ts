// SPDX-License-Identifier: GPL-3.0-only
import { reject, type PortalSnapshot, type RegistrationState, type RequestRevision, type PortalPolicy } from "./model.ts";
import { readDeclaration, canonicalJson } from "./validation.ts";

/** Compatibility is evidence, never a rewritten declaration or a guessed notice. */
export function readReviewedDeclaration(s: PortalSnapshot, root: RegistrationState,
  revision: RequestRevision, policy: PortalPolicy) {
  const evidence = s.admissionContracts?.find(x => x.requestId === root.id && x.revision === revision.revision);
  if (!evidence) return readDeclaration(revision.declaration, policy, s.config, s.program);
  const material = (c: PortalSnapshot["config"]) => ({ eventId: c.eventId, attendanceMode: c.attendanceMode,
    block: c.block, allowedGroupIds: c.allowedGroupIds, disciplineKey: c.disciplineKey, fieldPolicy: c.fieldPolicy });
  if (evidence.contractId !== evidence.currentContractId ||
      evidence.admittedConfig.version !== revision.configVersionSeen ||
      canonicalJson(material(evidence.admittedConfig)) !== canonicalJson(material(s.config)))
    reject("RECONCILIATION_REQUIRED", "$request.admissionContract");
  return readDeclaration(revision.declaration, policy, evidence.admittedConfig, s.program);
}
