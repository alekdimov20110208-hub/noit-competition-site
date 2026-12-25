// SPDX-License-Identifier: GPL-3.0-only
import type { TransactionDatabase } from "../db/transaction.ts";
import { eventColumns, type EventRow } from "../events/model.ts";
import { taskContext, buildSnapshot } from "../seminar/snapshot.ts";
import { PortalError } from "./contracts.ts";
import { programFacts } from "./public-config.ts";
import type { PortalSource, PortalRepository } from "./repository.ts";
import type { PortalConfig, RegistrationDeclaration } from "./model.ts";
import { parsePortalConfig } from "./validation.ts";
import { registrationKey } from "../events/registration-fields.ts";
import { intakePolicy } from "./policy.ts";

export function supported(
  config: Pick<PortalConfig, "disciplineKey" | "fieldPolicy">,
  hosted: boolean,
) {
  const fields = config.fieldPolicy;
  return (
    (fields.sport ? !!registrationKey({key:config.disciplineKey??"",version:fields.sport.profileVersion}) : config.disciplineKey === "aikido") &&
    (!hosted ||
      !(
        fields.contactEmail ||
        fields.experienceText ||
        fields.personalEquipment
      ))
  );
}

export function requireMinimalDeclaration(value: RegistrationDeclaration) {
  if (
    value.contactEmail !== null ||
    value.experienceText !== null ||
    value.personalEquipment.length !== 0
  )
    throw new PortalError(400, "UNSUPPORTED_FIELDS");
}

// This decision is calculated again inside the availability transaction.
// Lock Event first, the same serialization point as the existing SQL writers.
// A stale or incomplete program must never prevent an emergency CLOSE.
export async function lockedSource(
  tx: TransactionDatabase,
  repo: PortalRepository,
  event: string,
  actor: string,
) {
  const row = (
    await tx.query(
      `SELECT ${eventColumns} FROM public.event WHERE id=$1 FOR UPDATE`,
      [event],
    )
  ).rows[0] as EventRow | undefined;
  const member = (
    await tx.query(
      `SELECT m.id FROM public.event_member m JOIN public."user" u ON u.id=m.user_id
    WHERE m.event_id=$1 AND m.user_id=$2 AND m.active AND m.deactivated_at IS NULL
      AND m.access_role='ORGANIZER' AND u.active FOR SHARE OF m,u`,
      [event, actor],
    )
  ).rows[0] as { id: string } | undefined;
  if (!row || row.archived_at !== null || !member)
    throw new PortalError(403, "ORGANIZER_REQUIRED");
  const source = await repo.source(event, actor, tx);
  if (!source) throw new PortalError(403, "ORGANIZER_REQUIRED");
  return { row, member, source };
}

export function scopeCurrent({ event, state }: PortalSource, hosted: boolean) {
  if (
    !state ||
    !supported(state.config, hosted) ||
    !state.publicInfo ||
    !state.groupDisplay ||
    event.archived ||
    !event.registrationAvailable ||
    state.sourceEventVersion !== event.version ||
    state.sourceProgramRevision !== event.programRevision
  )
    return false;
  try {
    const program = event.program;
    return (
      parsePortalConfig(state.config, intakePolicy, programFacts(event)).ok &&
      program.groups.every(
        (g) =>
          g.compositionConfirmed &&
          program.sessions.some((s) => s.groupIds.includes(g.id)),
      )
    );
  } catch {
    return false;
  }
}

export async function openingBlocker(
  tx: TransactionDatabase,
  facts: Awaited<ReturnType<typeof lockedSource>>,
  hosted: boolean,
) {
  const { source, row, member } = facts;
  if (
    !scopeCurrent(source, hosted) ||
    (hosted && !(Date.parse(source.state!.config.block.endAt) > Date.now()))
  )
    return "CONFIG_REFRESH_REQUIRED" as const;
  const { tasks, links } = await taskContext(tx, row.id);
  try {
    const evaluation = buildSnapshot(
      structuredClone(source.event.program),
      row,
      source.event.programRevision,
      member.id,
      tasks,
      links,
    );
    if (
      evaluation.incomplete.length ||
      evaluation.validation.empty ||
      evaluation.validation.outcome !== "constraints_satisfied" ||
      evaluation.validation.findings.length
    )
      return "NATIVE_INPUT_UNAVAILABLE" as const;
  } catch {
    return "NATIVE_INPUT_UNAVAILABLE" as const;
  }
  return null;
}

// New operational approvals must use a supported, explicitly open or paused
// intake. Prior receipts, protective removal and suspension remain available.
export function requireOperational(config: PortalConfig) {
  if (!supported(config, true) || config.availability === "CLOSED")
    throw new PortalError(409, "UNSUPPORTED_CONFIGURATION");
}
