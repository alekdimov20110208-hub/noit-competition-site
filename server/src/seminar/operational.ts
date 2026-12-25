// SPDX-License-Identifier: GPL-3.0-only
import {
  legacy,
  operationsFor,
  trainingMode,
  type Demand,
} from "../events/training-catalog.ts";
import type { ProfileBinding } from "../events/domain-profiles.ts";
import type {
  ConstraintFinding,
  ProgramEvaluation,
  ProgramFinding,
} from "./domain/program-types.ts";
import type { SessionId, GroupId, ZoneId, PoolId } from "./domain/types.ts";
import { expand, interval } from "./domain/program-arithmetic.ts";
import { sweepEquipment, type Reservation } from "./domain/equipment-sweep.ts";
import { finish } from "./domain/program-evaluate.ts";
import { localInstant, type Program, type Session } from "./model.ts";

export function portalCompatible(p: Program) {
  return (
    p.groups.every(
      (g) => !g.experience && !g.rank && !g.mode && !g.weightBand,
    ) &&
    p.zones.every((z) => !z.space && !z.sharedWith) &&
    p.instructors.every((i) =>
      i.practiceTypes.every((k) => legacy.kinds.some((value) => value === k)),
    ) &&
    p.equipmentPools.every(
      (r) =>
        legacy.resources.includes(r.equipmentType) &&
        r.supplyUnknown === undefined,
    ) &&
    p.sessions.every(
      (s) =>
        legacy.kinds.includes(s.practiceType) &&
        !s.requiredSpace &&
        !s.personalEquipment &&
        !s.experience &&
        !s.rank &&
        !s.mode &&
        !s.weightBand &&
        !s.supervision &&
        !s.contact &&
        s.policyConfirmed === undefined &&
        s.equipment.every((e) => !e.demand),
    )
  );
}

// Parser bounds: 50 groups × 100,000 people × 100,000 units. The sum
// across 100 sessions still fits a safe integer. Round each session up once.
export function requiredUnits(
  rule: Demand,
  groups: number,
  people: number | null,
) {
  switch (rule.basis) {
    case "fixed":
      return rule.units;
    case "group":
      return rule.units * groups;
    case "participant":
      return people === null ? null : rule.units * people;
    case "perN":
      return people === null
        ? null
        : rule.units * Math.ceil(people / rule.per!);
  }
}
type Load = {
  sessionId: string;
  poolId: string;
  required: number | null;
  reserved: number;
  available: number | null;
};
export function operationalReview(
  p: Program,
  profile: ProfileBinding | null | undefined,
  timezone: string,
  complete: Session[],
  base: ProgramEvaluation,
) {
  const ops = operationsFor(profile);
  const demands: Load[] = [];
  const warnings: {
    code: "PERSONAL_CHECK";
    sessionId: string;
    text: string;
  }[] = [];
  if (ops === legacy || base.outcome === "invalid_input")
    return { evaluation: base, demands, warnings, policyBlocked: false };
  const findings: ProgramFinding[] = [];
  const policyRef = profile!.key + "/v" + profile!.version;
  const projected = new Map<string, Reservation[]>();
  const custom = new Set<string>();
  const pools = new Map(p.equipmentPools.map((pool) => [pool.id, pool]));
  const stamp = (wall: string) => Date.parse(localInstant(wall, timezone));
  for (const session of complete) {
    const sessionId = session.id as SessionId;
    const facts = { sessionIds: [sessionId], policyRef };
    const add = (
      finding: Omit<ConstraintFinding, "sessionIds" | "policyRef">,
    ) => findings.push({ ...facts, ...finding });
    const groups = session.groupIds.map((id) =>
      p.groups.find((g) => g.id === id)!,
    );
    const count = groups.every((g) => g.compositionConfirmed)
      ? groups.reduce((a, g) => a + g.expectedHeadcount, 0)
      : null;
    const span = {
      start: stamp(session.startLocal),
      end: stamp(session.endLocal),
    };
    const zone = p.zones.find((z) => z.id === session.zoneId)!;
    if (session.personalEquipment)
      warnings.push({
        code: "PERSONAL_CHECK",
        sessionId,
        text: session.personalEquipment,
      });
    if (
      ops.supervised.includes(session.practiceType) &&
      (!session.supervision || !session.policyConfirmed)
    )
      add({
        code: "SUPERVISION_UNCONFIRMED",
        status: "unknown",
        entityIds: [],
        rule: "R03",
        explanation:
          "Specify the supervision requirement and confirm the operational policy. The lead also needs this exact session competency.",
      });
    for (const key of ops.attributes) {
      const required =
        key === "mode"
          ? (trainingMode(session.practiceType) ?? session.mode)
          : session[key];
      if (!required) continue;
      for (const g of groups)
        if (g[key] !== required)
          add({
            code: g[key] ? "ELIGIBILITY_MISMATCH" : "ELIGIBILITY_UNKNOWN",
            status: g[key] ? "conflict" : "unknown",
            rule: "R05",
            dimension: key,
            expectedLabel: required,
            ...(g[key] ? { observedLabel: g[key] } : {}),
            entityIds: [g.id as GroupId],
            explanation:
              "Review the configured session condition and assigned group label.",
          });
    }
    if (session.requiredSpace && session.requiredSpace !== zone.space)
      add({
        code: zone.space ? "SPACE_TYPE_MISMATCH" : "SPACE_TYPE_UNKNOWN",
        status: zone.space ? "conflict" : "unknown",
        rule: "R06",
        expectedLabel: session.requiredSpace,
        ...(zone.space ? { observedLabel: zone.space } : {}),
        entityIds: [zone.id as ZoneId],
        explanation: "Select a zone matching the requested space type.",
      });
    const buffered = expand(
      span,
      p.policy.setupMinutes,
      p.policy.zoneTurnaroundMinutes,
      "R06",
      [sessionId],
    );
    const physical = zone.sharedWith
      ? p.zones.find((z) => z.id === zone.sharedWith)!
      : zone;
    for (const area of new Set([zone, physical])) {
      const states = area.availability.filter(
        (a) =>
          stamp(a.startLocal) < buffered.end &&
          stamp(a.endLocal) > buffered.start,
      );
      const blocked = states.some((a) => a.state === "unavailable");
      let end = buffered.start;
      for (const win of states
        .filter((a) => a.state === "available")
        .sort((a, b) => a.startLocal.localeCompare(b.startLocal)))
        if (stamp(win.startLocal) <= end)
          end = Math.max(end, stamp(win.endLocal));
      if (
        blocked ||
        states.some((a) => a.state === "unknown") ||
        (area !== zone && end < buffered.end)
      )
        add({
          code: blocked ? "SPACE_BLOCKED" : "ZONE_AVAILABILITY_UNKNOWN",
          status: blocked ? "conflict" : "unknown",
          entityIds: [area.id as ZoneId],
          rule: "R06",
          interval: interval(buffered),
          explanation:
            "Check the entire exclusive physical area including setup and turnaround.",
        });
    }
    for (const booking of session.equipment) {
      const pool = pools.get(booking.poolId)!;
      const ids = [pool.id as PoolId];
      const required = booking.demand
        ? requiredUnits(booking.demand, groups.length, count)
        : null;
      const available = pool.supplyUnknown
        ? null
        : pool.totalUnits - pool.unavailableUnits;
      demands.push({
        sessionId,
        poolId: pool.id,
        required,
        reserved: booking.quantity,
        available,
      });
      if (pool.supplyUnknown)
        add({
          code: "SUPPLY_UNKNOWN",
          status: "unknown",
          rule: "R08",
          entityIds: ids,
          explanation: "Confirm available stock before relying on this pool.",
        });
      if (booking.demand) {
        custom.add(pool.id);
        if (required === null)
          add({
            code: "EQUIPMENT_DEMAND_UNKNOWN",
            status: "unknown",
            rule: "R09",
            entityIds: ids,
            explanation:
              "Confirm all contributing group counts to calculate demand.",
          });
        else if (required > booking.quantity)
          add({
            code: "RESERVATION_SHORTFALL",
            status: "conflict",
            rule: "R09",
            required,
            actual: booking.quantity,
            entityIds: ids,
            explanation:
              "Reserve the required number explicitly or revise the session.",
          });
      }
      const rows = projected.get(pool.id) ?? [];
      rows.push({
        sessionId,
        quantity:
          required === null
            ? booking.quantity
            : Math.max(required, booking.quantity),
        ...expand(
          span,
          p.policy.setupMinutes,
          p.policy.equipmentTurnaroundMinutes,
          "R08",
          [sessionId],
        ),
      });
      projected.set(pool.id, rows);
    }
  }
  // Replace only the supply comparison for pools with a planning rule. Actual
  // bookings stay unchanged in the snapshot, including legacy Jo/Ken checks.
  const retained = base.findings.filter(
    (f) =>
      f.code !== "EQUIPMENT_OVERLOAD" ||
      (!custom.has(f.poolId) && !pools.get(f.poolId)?.supplyUnknown),
  );
  for (const id of custom) {
    const pool = pools.get(id)!;
    if (pool.supplyUnknown) continue;
    const availableSupply = pool.totalUnits - pool.unavailableUnits;
    const poolId = id as PoolId;
    for (const hit of sweepEquipment(projected.get(id)!, availableSupply))
      findings.push({
        rule: "R08",
        code: "EQUIPMENT_OVERLOAD",
        status: "conflict",
        poolId,
        entityIds: [poolId],
        sessionIds: hit.sessionIds,
        interval: interval(hit),
        totalDemand: hit.totalDemand,
        availableSupply,
        deficit: hit.deficit,
        policyRef,
        explanation:
          "Concurrent demand exceeds available stock. Review the stock, reservations and timing.",
      });
  }
  return {
    evaluation: finish([...retained, ...findings]),
    demands,
    warnings,
    policyBlocked: findings.length > 0,
  };
}
