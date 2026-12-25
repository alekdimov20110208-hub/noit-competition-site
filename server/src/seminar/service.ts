import { isRestorationInput,restoreResourceInTransaction,type RestorationInput,type LifecycleOutwardReceipt } from "../participant-portal/lifecycle-service.ts";
import { lifecycleFailure } from "../participant-portal/lifecycle-repository.ts";
import { portalMode } from "../participant-portal/profile.ts";
import type { HostedPortal } from "../participant-portal/hosted.ts";
import { PortalError } from "../participant-portal/contracts.ts";
import { createHash, randomUUID } from "node:crypto";
import type { AuthenticatedUser } from "../auth/session.ts";
import { UnauthorizedError } from "../auth/session.ts";
import {
  inTransaction,
  type TransactionPool,
  type TransactionDatabase,
} from "../db/transaction.ts";
import { legacySeminarDayLimit, permitsSeminar } from "../events/domain-profiles.ts";
import { eventColumns, type EventRow } from "../events/model.ts";
import {
  emptyProgram,
  fail,
  id,
  object,
  version,
  text,
  collections,
  parseEntity,
  integer,
  window,
  localInstant,
  type Program,
  type Collection,
} from "./model.ts";
import {portalCompatible} from "./operational.ts";
import { buildSnapshot, taskContext } from "./snapshot.ts";
import { canonicalResponseValue } from "./domain/response-core.ts";
import { analyzeInstructorChange } from "./domain/impact.ts";
import { createResponseSession } from "./domain/response-session.ts";
import type {
  WorkflowResult,
  ResponseSession,
  ResponsePreview,
} from "./domain/response-types.ts";
import type {
  SeminarSnapshot,
  InstructorUnavailableChange,
} from "./domain/types.ts";
export const digest = (v: unknown) =>
  createHash("sha256").update(canonicalResponseValue(v)).digest("hex");
type State = {
  actorName?: string;
  event: EventRow;
  actor: string;
  revision: number;
  program: Program;
};
type Entry = {
  op: "create" | "consent" | "approve" | "apply";
  request: Record<string, unknown>;
  at: number;
};
type ResponseRow = {
  id: string;
  actor_member_id: string;
  base_revision: number;
  source_digest: string;
  snapshot: SeminarSnapshot;
  change: InstructorUnavailableChange;
  journal: Entry[];
  version: number;
};
function unwrap<T>(r: WorkflowResult<T>): T {
  if (!r.ok) return fail(r.code, 409);
  return r.value;
}
function execute(session: ResponseSession, e: Entry): unknown {
  if (e.op === "create") return unwrap(session.createDraft(e.request, e.at));
  if (e.op === "consent") return unwrap(session.recordConsent(e.request, e.at));
  if (e.op === "approve") return unwrap(session.approve(e.request, e.at));
  return unwrap(session.apply(e.request, e.at));
}
function restore(row: ResponseRow) {
  const session = unwrap(
    createResponseSession(row.snapshot, row.change, {
      id: "SYN-LOCAL-REVIEW",
      version: "1",
      ttlMs: 86400000,
    }),
  );
  for (const entry of row.journal) execute(session, entry);
  return session;
}
function preview(session: ResponseSession, at: number): ResponsePreview {
  return unwrap(session.getDraft("RP1", at));
}
function bound(s: ResponsePreview) {
  return {
    eventId: s.representation.eventId,
    draftId: s.representation.id,
    draftRevision: s.representation.draftRevision,
    draftDigest: s.digest,
  };
}
export async function initializeSeminar(
  tx: TransactionDatabase,
  eventId: string,
) {
  await tx.query(
    "INSERT INTO public.seminar_program(event_id,document) VALUES($1,$2::jsonb)",
    [eventId, JSON.stringify(emptyProgram())],
  );
}
export function createSeminarService(pool: TransactionPool, portal: "OFF" | "LOCAL" | HostedPortal["restoration"] = portalMode(process.env)==="LOCAL"?"LOCAL":"OFF") {
  const restorationEnabled=portal!=="OFF";

  async function authorized<T>(
    user: AuthenticatedUser,
    eventId: string,
    work: (
      tx: TransactionDatabase,
      state: State | null,
      event: EventRow,
      actor: string,
    ) => Promise<T>,
    readOnly = false,
  ) {
    if (!user?.id) throw new UnauthorizedError();
    eventId = id(eventId);
    return inTransaction(pool, async (tx) => {
      const event = (
        await tx.query(
          `SELECT ${eventColumns} FROM public.event WHERE id=$1 FOR ${readOnly ? "SHARE" : "UPDATE"}`,
          [eventId],
        )
      ).rows[0] as EventRow | undefined;
      const member = (
        await tx.query(
          `SELECT m.id,m.access_role FROM public.event_member m JOIN public."user" u ON u.id=m.user_id WHERE m.event_id=$1 AND m.user_id=$2 AND m.active AND m.deactivated_at IS NULL AND u.active FOR SHARE OF m,u`,
          [eventId, user.id],
        )
      ).rows[0] as { id: string; access_role: string } | undefined;
      if (!event || !member) fail("NOT_FOUND", 404);
      if (member!.access_role !== "ORGANIZER") fail("FORBIDDEN", 403);
      if (event!.archived_at !== null) fail("EVENT_ARCHIVED", 403);
      if (!permitsSeminar(event!.profile)) {
        // Navigation sees a disabled seminar. No snapshot projection, activation,
        // entity, policy, task link or replacement may invoke the Aikido engine.
        if (readOnly) return work(tx, null, event!, member!.id);
        fail("UNSUPPORTED_PROFILE", 409);
      }
      const row = (
        await tx.query(
          `SELECT revision,document FROM public.seminar_program WHERE event_id=$1 FOR ${readOnly ? "SHARE" : "UPDATE"}`,
          [eventId],
        )
      ).rows[0] as { revision: number; document: Program } | undefined;
      return work(
        tx,
        row
          ? {
              event: event!,
              actor: member!.id,
              actorName: user.name,
              revision: row.revision,
              program: row.document,
            }
          : null,
        event!,
        member!.id,
      );
    });
  }
  function required(s: State | null): State {
    return s ?? fail("SEMINAR_NOT_ENABLED", 404);
  }
  function fresh(s: State, input: unknown) {
    if (version(input) !== s.revision) fail("STALE_SOURCE", 409);
  }
  async function audit(
    tx: TransactionDatabase,
    s: State,
    action: string,
    evidence: Record<string, unknown>,
    responseId: string | null = null,
  ) {
    await tx.query(
      "INSERT INTO public.seminar_decision(id,event_id,actor_member_id,response_id,action,evidence) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
      [
        randomUUID(),
        s.event.id,
        s.actor,
        responseId,
        action,
        JSON.stringify({ ...evidence, actorLabel: s.actorName ?? "Organizer" }),
      ],
    );
  }
  async function project(tx: TransactionDatabase, s: State, actor = s.actor) {
    const ctx = await taskContext(tx, s.event.id);
    return {
      ...buildSnapshot(
        s.program,
        s.event,
        s.revision,
        actor,
        ctx.tasks,
        ctx.links,
      ),
      tasks: ctx.tasks,
      taskLinks: ctx.links,
    };
  }
  async function captureView(tx: TransactionDatabase, s: State) {
    const context = await taskContext(tx, s.event.id);
    const responses = (
      await tx.query(
        "SELECT id,actor_member_id,base_revision,source_digest,snapshot,change,journal,version FROM public.seminar_response WHERE event_id=$1 ORDER BY created_at DESC,id DESC LIMIT 32",
        [s.event.id],
      )
    ).rows as ResponseRow[];
    const history = (
      await tx.query(
        "SELECT id,action,evidence,created_at FROM public.seminar_decision WHERE event_id=$1 ORDER BY created_at DESC,id DESC LIMIT 200",
        [s.event.id],
      )
    ).rows;
    return { context, responses, history };
  }
  function renderView(s: State, captured: Awaited<ReturnType<typeof captureView>>) {
    const { context, responses, history } = captured;
    const p = {
      ...buildSnapshot(s.program, s.event, s.revision, s.actor, context.tasks, context.links),
      tasks: context.tasks,
      taskLinks: context.links,
    };
    return {
      enabled: true,
      event: {
        id: s.event.id,
        name: s.event.name,
        ...(s.event.profile?{profile:s.event.profile}:{}),
        startDate: s.event.start_date,
        endDate: s.event.end_date,
        timezone: s.event.timezone,
      },
      revision: s.revision,
      program: s.program,
      validation: p.validation,
      tasks: p.tasks,
      taskLinks: p.taskLinks,
      history,
      responses: responses.map((row) => {
        const session = restore(row),
          draft = preview(session, Date.now());
        return {
          id: row.id,
          version: row.version,
          change: row.change,
          impact: analyzeInstructorChange(row.snapshot, row.change),
          preview: draft,
          stale:
            draft.freshness.expiresAt <= Date.now() ||
            row.base_revision !== s.revision ||
            row.source_digest !==
              digest(
                buildSnapshot(
                  s.program,
                  s.event,
                  s.revision,
                  row.actor_member_id,
                  p.tasks,
                  p.taskLinks,
                ).snapshot,
              ),
          approval: draft.currentApprovalId
            ? session.getState().history.findLast((h) => h.kind === "approved")
                ?.evidence
            : null,
        };
      }),
    };
  }
  async function view(tx: TransactionDatabase, s: State) {
    return renderView(s, await captureView(tx, s));
  }
  async function save(tx: TransactionDatabase, s: State) {
    await project(tx, s);
    if(s.event.profile?.key==="aikido"&&!portalCompatible(s.program)&&
      (await tx.query("SELECT 1 FROM public.portal_event_state WHERE event_id=$1 AND NOT field_policy ? 'sport'",[s.event.id])).rows.length)
      fail("PORTAL_SCOPE_LOCKED",409);
    await tx.query(
      "UPDATE public.seminar_program SET document=$2::jsonb,revision=revision+1,updated_at=clock_timestamp() WHERE event_id=$1",
      [s.event.id, JSON.stringify(s.program)],
    );
    s.revision++;
  }
  type EntityView=Awaited<ReturnType<typeof view>>;
  function entity(user:AuthenticatedUser,eventId:string,kind:Collection,entityId:string|null,method:"POST"|"PUT"|"DELETE",input:RestorationInput):Promise<LifecycleOutwardReceipt>;
  function entity(user:AuthenticatedUser,eventId:string,kind:Collection,entityId:string|null,method:"POST"|"PUT"|"DELETE",input:unknown):Promise<EntityView>;
  function entity(user:AuthenticatedUser,eventId:string,kind:Collection,entityId:string|null,method:"POST"|"PUT"|"DELETE",input:unknown):Promise<EntityView|LifecycleOutwardReceipt>{
    return authorized<EntityView|LifecycleOutwardReceipt>(user,eventId,async(tx,state)=>{
        if(isRestorationInput(input)){
          if(!restorationEnabled)throw new PortalError(503,"LOCAL_PORTAL_REQUIRED");
          required(state);
          if(typeof portal==="function")await portal(tx,eventId);
          const restored=await restoreResourceInTransaction(tx,user.id,eventId,kind,entityId,method,input,required(state).event.profile);
          return restored;
        }

        const s = required(state),
          r = object(
            input,
            method === "DELETE"
              ? ["expectedRevision"]
              : ["expectedRevision", "entity"],
          );
        fresh(s, r.expectedRevision);
        if (!collections.includes(kind)) fail("INVALID_COLLECTION");
        const rows = s.program[kind] as { id: string }[];
        const previous = s.program[kind].find((x) => x.id === entityId);
        const existing = entityId
          ? rows.findIndex((e) => e.id === id(entityId))
          : -1;
        if (method !== "POST" && existing < 0) fail("NOT_FOUND", 404);
        const entity =
          method === "DELETE"
            ? null
            : parseEntity(
                kind,
                r.entity,
                entityId ? id(entityId) : randomUUID(),
                s.event.profile,
              );
        if (method === "POST") rows.push(entity!);
        else if (method === "PUT") rows[existing] = entity!;
        else {
          const needle = entityId!;
          if (
            (
              await tx.query(
                "SELECT id FROM public.seminar_response WHERE event_id=$1 AND (snapshot::text LIKE $2 OR change::text LIKE $2) LIMIT 1",
                [s.event.id, "%" + needle + "%"],
              )
            ).rows.length
          )
            fail("REFERENCED_BY_HISTORY", 409);
          if (
            kind === "sessions" &&
            (
              await tx.query(
                "SELECT task_id FROM public.seminar_task_link WHERE event_id=$1 AND session_id=$2",
                [s.event.id, needle],
              )
            ).rows.length
          )
            fail("REFERENCED_BY_TASK", 409);
          rows.splice(existing, 1);
        }
        await save(tx, s);
        await audit(tx, s, "entity_" + method.toLowerCase(), {
          collection: kind,
          id: entity?.id ?? entityId,
          label: entity
            ? "label" in entity
              ? entity.label
              : entity.title
            : previous
              ? "label" in previous
                ? previous.label
                : previous.title
              : "",
        });
        return view(tx, s);

    }).catch((error: unknown) => {
      if (isRestorationInput(input)) return lifecycleFailure(error);
      if (error instanceof Error && "code" in error && error.code==="P0021" &&
          error.message==="CONTRACT_LOCKED" && "detail" in error && error.detail==="409")
        return lifecycleFailure(error);
      // The portal's DERIVED roster owns the headcount. Map only its
      // exact, already rejected manual edit, even after the global OFF switch.
      // Preserve the writer ban and keep every other error intact.
      if (
        kind === "groups" && method === "PUT" &&
        error instanceof Error && "code" in error && error.code === "P0021" &&
        error.message === "DERIVED_WRITER_BLOCKED" && "detail" in error && error.detail === "409"
      ) return lifecycleFailure(error);
      throw error;
    });
  }
  return {
    read: async (user: AuthenticatedUser, eventId: string) => {
      // Retain Event -> membership/identity -> program -> task authorization
      // locks through capture. Readers share these gates; every seminar writer
      // still takes exclusive Event/program locks. Pure projection/replay runs
      // after COMMIT and release, never while occupying a pool slot or a lock.
      const captured = await authorized(user, eventId, async (tx, s) =>
        s ? { state: s, data: await captureView(tx, s) } : null, true);
      return captured ? renderView(captured.state, captured.data) : { enabled: false };
    },
    enable: (user: AuthenticatedUser, eventId: string, input: unknown) =>
      authorized(user, eventId, async (tx, state, event, actor) => {
        object(input, []);
        if (state) return view(tx, state);
        const length =
          (Date.parse(event.end_date) - Date.parse(event.start_date)) /
            86400000 +
          1;
        if (length > legacySeminarDayLimit) fail("EVENT_TOO_LONG");
        await initializeSeminar(tx, eventId);
        const s = { event, actor, revision: 1, program: emptyProgram() };
        await audit(tx, s, "seminar_enabled", {});
        return view(tx, s);
      }),
    entity,
    policy: (user: AuthenticatedUser, eventId: string, input: unknown) =>
      authorized(user, eventId, async (tx, state) => {
        const s = required(state),
          r = object(input, ["expectedRevision", "policy"]);
        fresh(s, r.expectedRevision);
        const p = object(r.policy, Object.keys(s.program.policy));
        for (const key of Object.keys(
          s.program.policy,
        ) as (keyof Program["policy"])[])
          s.program.policy[key] = integer(p[key], 1440);
        await save(tx, s);
        await audit(tx, s, "policy_updated", {});
        return view(tx, s);
      }),
    link: (
      user: AuthenticatedUser,
      eventId: string,
      input: unknown,
      remove = false,
    ) =>
      authorized(user, eventId, async (tx, state) => {
        const s = required(state),
          r = object(input, ["expectedRevision", "sessionId", "taskId"]);
        fresh(s, r.expectedRevision);
        const sessionId = id(r.sessionId),
          taskId = id(r.taskId);
        if (!s.program.sessions.some((e) => e.id === sessionId))
          fail("MISSING_REFERENCE");
        if (
          !(
            await tx.query(
              "SELECT id FROM public.task WHERE event_id=$1 AND id=$2 AND deleted_at IS NULL FOR SHARE",
              [s.event.id, taskId],
            )
          ).rows.length
        )
          fail("NOT_FOUND", 404);
        if (remove)
          await tx.query(
            "DELETE FROM public.seminar_task_link WHERE event_id=$1 AND session_id=$2 AND task_id=$3",
            [s.event.id, sessionId, taskId],
          );
        else
          await tx.query(
            "INSERT INTO public.seminar_task_link(event_id,session_id,task_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            [s.event.id, sessionId, taskId],
          );
        await save(tx, s);
        await audit(tx, s, remove ? "task_unlinked" : "task_linked", {
          sessionId,
          taskId,
        });
        return view(tx, s);
      }),
    taskEdge: (user: AuthenticatedUser, eventId: string, input: unknown) =>
      authorized(user, eventId, async (tx, state) => {
        const s = required(state),
          r = object(input, ["expectedRevision", "edges"]);
        fresh(s, r.expectedRevision);
        if (!Array.isArray(r.edges) || r.edges.length > 100)
          fail("INPUT_LIMIT_EXCEEDED");
        s.program.taskEdges = (r.edges as unknown[]).map((x) => {
          const e = object(x, ["prerequisiteTaskId", "dependentTaskId"]);
          return {
            prerequisiteTaskId: id(e.prerequisiteTaskId),
            dependentTaskId: id(e.dependentTaskId),
          };
        });
        await save(tx, s);
        await audit(tx, s, "task_dependencies_updated", {});
        return view(tx, s);
      }),
    propose: (user: AuthenticatedUser, eventId: string, input: unknown) =>
      authorized(user, eventId, async (tx, state) => {
        const s = required(state),
          r = object(input, [
            "expectedRevision",
            "instructorId",
            "startLocal",
            "endLocal",
          ]);
        fresh(s, r.expectedRevision);
        let p = await project(tx, s);
        if (p.policyBlocked || p.incomplete.length || !s.program.sessions.length)
          fail("INCOMPLETE_PROGRAM", 409);
        if (
          (
            await tx.query(
              "SELECT count(*)::int AS n FROM public.seminar_response WHERE event_id=$1",
              [s.event.id],
            )
          ).rows.some((x) => (x as { n: number }).n >= 32)
        )
          fail("RESPONSE_LIMIT", 409);
        window(
          {
            startLocal: r.startLocal,
            endLocal: r.endLocal,
            state: "unavailable",
          },
          s.event.timezone,
          s.event.start_date,
          s.event.end_date,
        );
        const affected = s.program.instructors.find(
          (i) => i.id === id(r.instructorId),
        );
        if (!affected) fail("MISSING_REFERENCE");
        const startLocal = String(r.startLocal),
          endLocal = String(r.endLocal);
        affected!.availability = affected!.availability.flatMap((a) => {
          if (
            a.state !== "available" ||
            a.endLocal <= startLocal ||
            a.startLocal >= endLocal
          )
            return [a];
          return [
            ...(a.startLocal < startLocal
              ? [{ ...a, endLocal: startLocal }]
              : []),
            ...(a.endLocal > endLocal ? [{ ...a, startLocal: endLocal }] : []),
          ];
        });
        affected!.availability.push({
          startLocal,
          endLocal,
          state: "unavailable",
        });
        await save(tx, s);
        p = await project(tx, s);
        const change = {
          id: randomUUID(),
          eventId: s.event.id,
          kind: "instructor_unavailable",
          instructorId: id(r.instructorId),
          interval: {
            startAt: localInstant(r.startLocal, s.event.timezone),
            endAt: localInstant(r.endLocal, s.event.timezone),
          },
          recordedRevision: String(s.revision),
        };
        const session = unwrap(
          createResponseSession(p.snapshot, change, {
            id: "SYN-LOCAL-REVIEW",
            version: "1",
            ttlMs: 86400000,
          }),
        );
        const at = Date.now(),
          entry: Entry = {
            op: "create",
            request: { eventId: s.event.id, actorId: s.actor },
            at,
          };
        execute(session, entry);
        const responseId = randomUUID();
        await tx.query(
          "INSERT INTO public.seminar_response(id,event_id,actor_member_id,base_revision,source_digest,snapshot,change,journal) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb)",
          [
            responseId,
            s.event.id,
            s.actor,
            s.revision,
            digest(p.snapshot),
            JSON.stringify(p.snapshot),
            JSON.stringify(change),
            JSON.stringify([entry]),
          ],
        );
        await audit(
          tx,
          s,
          "unavailability_and_proposal_recorded",
          {
            change,
            impact: session.getState().rootChange,
            proposal: preview(session, at),
          },
          responseId,
        );
        return view(tx, s);
      }),
    respond: (
      user: AuthenticatedUser,
      eventId: string,
      responseId: string,
      op: "consent" | "approve" | "apply",
      input: unknown,
    ) =>
      authorized(user, eventId, async (tx, state) => {
        const s = required(state),
          r = object(input, [
            "expectedRevision",
            "expectedResponseVersion",
            "proposalDigest",
            ...(op === "consent"
              ? ["sessionId", "decision", "note"]
              : op === "approve"
                ? ["approve"]
                : ["approvalId", "approvalDigest", "operationKey"]),
          ]);
        responseId = id(responseId);
        const row = (
          await tx.query(
            "SELECT * FROM public.seminar_response WHERE event_id=$1 AND id=$2 FOR UPDATE",
            [s.event.id, responseId],
          )
        ).rows[0] as ResponseRow | undefined;
        if (!row) fail("NOT_FOUND", 404);
        if (row!.actor_member_id !== s.actor)
          fail("PROPOSAL_ORGANIZER_MISMATCH", 403);
        let key: string | undefined;
        const fingerprint = digest({ responseId, request: r });
        if (op === "apply") {
          key =
            typeof r.operationKey === "string" &&
            /^[A-Za-z0-9._-]{1,64}$/.test(r.operationKey)
              ? r.operationKey
              : fail("INVALID_OPERATION_KEY");
          const old = (
            await tx.query(
              "SELECT fingerprint,result FROM public.seminar_receipt WHERE event_id=$1 AND actor_member_id=$2 AND operation_key=$3",
              [s.event.id, s.actor, key],
            )
          ).rows[0] as { fingerprint: string; result: unknown } | undefined;
          if (old) {
            if (old.fingerprint !== fingerprint)
              fail("OPERATION_KEY_CONFLICT", 409);
            return {
              replayed: true,
              receipt: old.result,
              view: await view(tx, s),
            };
          }
        }
        fresh(s, r.expectedRevision);
        if (version(r.expectedResponseVersion) !== row!.version)
          fail("STALE_DRAFT", 409);
        const current = await project(tx, s, row!.actor_member_id);
        if (
          row!.base_revision !== s.revision ||
          row!.source_digest !== digest(current.snapshot)
        )
          fail("STALE_SOURCE", 409);
        const session = restore(row!),
          at = Date.now(),
          d = preview(session, at);
        if (r.proposalDigest !== d.digest) fail("STALE_DRAFT", 409);
        let request: Record<string, unknown> = {
          ...bound(d),
          actorId: s.actor,
        };
        if (op === "consent") {
          const requirement = d.requiredConsent.find(
            (c) => c.sessionId === id(r.sessionId),
          );
          if (!requirement) fail("CONSENT_MISMATCH", 409);
          const prev = d.recordedConsent.find(
            (c) => c.sessionId === r.sessionId,
          );
          text(r.note);
          request = {
            ...request,
            ...requirement!,
            startAt: requirement!.interval.startAt,
            endAt: requirement!.interval.endAt,
            decision: r.decision,
            evidenceRevision: String(Number(prev?.evidenceRevision ?? 0) + 1),
          };
          delete request.interval;
        } else if (op === "approve")
          request = {
            ...request,
            sourceReadSetDigest: d.sourceReadSetDigest,
            seminarPolicyRef: d.policyRefs[0],
            reviewPolicyRef: d.policyRefs[1],
            approve: r.approve,
            acknowledgeChangeRevision: true,
          };
        else
          request = {
            ...request,
            approvalId: r.approvalId,
            approvalDigest: r.approvalDigest,
            operationKey: key,
          };
        const entry: Entry = { op, request, at },
          result = execute(session, entry);
        const journal = [...row!.journal, entry];
        await tx.query(
          "UPDATE public.seminar_response SET journal=$3::jsonb,version=version+1 WHERE event_id=$1 AND id=$2",
          [s.event.id, responseId, JSON.stringify(journal)],
        );
        let receipt: unknown;
        if (op === "apply") {
          const applied = session.getState().source;
          for (const assignment of applied.relationships)
            if (
              assignment.kind === "teaching_assignment" &&
              assignment.role === "lead"
            ) {
              const target = s.program.sessions.find(
                (x) => x.id === assignment.sessionId,
              )!;
              target.instructorId = assignment.instructorId;
              target.assignmentConfirmed =
                assignment.confirmation === "confirmed";
            }
          await save(tx, s);
          receipt = {
            responseId,
            operationKey: key,
            revision: s.revision,
            operations: d.representation.operations,
            reviewTaskIds: session.getState().reviewTaskIds,
            durable: true,
          };
          await tx.query(
            "INSERT INTO public.seminar_receipt(event_id,actor_member_id,operation_key,fingerprint,response_id,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
            [
              s.event.id,
              s.actor,
              key,
              fingerprint,
              responseId,
              JSON.stringify(receipt),
            ],
          );
        }
        await audit(
          tx,
          s,
          op,
          {
            result,
            ...(op === "consent"
              ? {
                  note: text(r.note),
                  provenance:
                    "Organizer-recorded consent obtained outside BudoGraph",
                }
              : {}),
            ...(receipt ? { receipt } : {}),
          },
          responseId,
        );
        return {
          replayed: false,
          ...(receipt ? { receipt } : {}),
          view: await view(tx, s),
        };
      }),
  };
}
export type SeminarService = ReturnType<typeof createSeminarService>;
