import { supportsSelectTopLayer } from "../../../components/budoSelectOverlay.ts";
import { BudoSelect } from "../../../components/BudoSelect.tsx";
import { useState } from "react";
import { CalendarDays, MapPin, Users, UserRound, Pencil } from "lucide-react";
import type { SeminarSnapshot } from "../generated-domain/types.ts";
import fixture from "../fixtures/canonical-seminar.json";
import { useRuntime } from "../providers/runtime-port.ts";
import { useCopy } from "../providers/copy.ts";
import { Sheet, ResultNote, FindingsList } from "./Primitives.tsx";
export function SessionEditor({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const { view, send, busy } = useRuntime(),
    { c, training, person, group, zone, practice, date, interval } = useCopy();
  const [editing, setEditing] = useState(false);
  if (!view) return null;
  return (
    <Sheet title={c("Тренировка", "Training session")} onClose={onClose}>
      <SessionBody
        key={id}
        source={view.state.source}
        id={id}
        editing={editing}
        setEditing={setEditing}
        onClose={onClose}
        send={send}
        busy={busy}
        copy={{ c, training, person, group, zone, practice, date, interval }}
      />
    </Sheet>
  );
}
type Copy = Pick<
  ReturnType<typeof useCopy>,
  | "c"
  | "training"
  | "person"
  | "group"
  | "zone"
  | "practice"
  | "date"
  | "interval"
>;
function SessionBody({
  source: s,
  id,
  editing,
  setEditing,
  onClose,
  send,
  busy,
  copy: p,
}: {
  source: SeminarSnapshot;
  id: string;
  editing: boolean;
  setEditing: (v: boolean) => void;
  onClose: () => void;
  send: (c: Record<string, unknown>) => Promise<void>;
  busy: boolean;
  copy: Copy;
}) {
  const { view } = useRuntime();
  const x = s.sessions.find((x) => x.id === id)!;
  const lead = s.relationships.find(
      (r) =>
        r.kind === "teaching_assignment" &&
        r.role === "lead" &&
        r.sessionId === id,
    ),
    g = s.relationships.find(
      (r) => r.kind === "session_group" && r.sessionId === id,
    ),
    z = s.relationships.find(
      (r) => r.kind === "session_zone_allocation" && r.sessionId === id,
    ),
    eq = s.relationships.find(
      (r) => r.kind === "equipment_reservation" && r.sessionId === id,
    );
  const [teacher, setTeacher] = useState(
      lead?.kind === "teaching_assignment" ? String(lead.instructorId) : "",
    ),
    [groupId, setGroup] = useState(
      g?.kind === "session_group" ? String(g.groupId) : "",
    ),
    [zoneId, setZone] = useState(
      z?.kind === "session_zone_allocation" ? String(z.zoneId) : "",
    ),
    [type, setType] = useState(String(x.practiceType)),
    [start, setStart] = useState(x.interval.startAt.slice(0, 16)),
    [end, setEnd] = useState(x.interval.endAt.slice(0, 16)),
    [pool, setPool] = useState(
      eq?.kind === "equipment_reservation" ? String(eq.poolId) : "",
    ),
    [quantity, setQuantity] = useState(
      eq?.kind === "equipment_reservation" ? String(eq.quantity) : "0",
    ),
    [saved, setSaved] = useState(false);
  async function save() {
    const raw = JSON.parse(JSON.stringify(s)) as typeof fixture;
    const session = raw.sessions.find((y) => y.id === id)!;
    session.practiceType = type;
    session.interval = {
      startAt: start + ":00" + x.interval.startAt.slice(-6),
      endAt: end + ":00" + x.interval.endAt.slice(-6),
    };
    for (const r of raw.relationships) {
      if (r.sessionId !== id) continue;
      if (r.kind === "teaching_assignment" && r.role === "lead") {
        if (r.instructorId !== teacher) r.confirmation = "pending";
        r.instructorId = teacher;
      }
      if (r.kind === "session_group") r.groupId = groupId;
      if (r.kind === "session_zone_allocation") r.zoneId = zoneId;
    }
    raw.relationships = raw.relationships.filter(
      (r) => !(r.kind === "equipment_reservation" && r.sessionId === id),
    );
    if (pool)
      raw.relationships.push({
        kind: "equipment_reservation",
        eventId: raw.event.id,
        sessionId: id,
        poolId: pool,
        quantity: Number(quantity),
      });
    await send({ op: "edit", snapshot: raw });
    setSaved(true);
  }
  const good =
    saved && (view?.lastResult as { ok?: boolean } | null)?.ok === true;
  return (
    <>
      <div className="task-drawer__identity">
        <h2>{p.training(s, x)}</h2>
        <p>
          {p.date(x.interval.startAt)} · {p.interval(x.interval)}
        </p>
      </div>
      {!editing ? (
        <>
          <dl className="session-facts">
            <div>
              <dt>
                <UserRound />
                {p.c("Инструктор", "Instructor")}
              </dt>
              <dd>
                {lead?.kind === "teaching_assignment"
                  ? p.person(s, lead.instructorId)
                  : p.c("Не е уточнен", "Not specified")}
              </dd>
            </div>
            <div>
              <dt>
                <Users />
                {p.c("Група", "Group")}
              </dt>
              <dd>
                {g?.kind === "session_group"
                  ? `${p.group(s, g.groupId)} · ${s.groups.find((x) => x.id === g.groupId)?.expectedHeadcount ?? p.c("неуточнен брой", "unknown count")} ${p.c("души", "people")}`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>
                <MapPin />
                {p.c("Място", "Training space")}
              </dt>
              <dd>
                {z?.kind === "session_zone_allocation"
                  ? p.zone(s, z.zoneId)
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>
                <CalendarDays />
                {p.c("Практика", "Practice")}
              </dt>
              <dd>{p.practice(x.practiceType)}</dd>
            </div>
          </dl>
          <FindingsList
            findings={
              view?.validation.findings.filter((f) =>
                f.sessionIds.includes(x.id),
              ) ?? []
            }
          />
          <div className="sheet-actions">
            <button
              className="button button--secondary"
              onClick={() => setEditing(true)}
              data-testid="edit-session"
            >
              <Pencil size={18} />
              {p.c("Редактирай тренировката", "Edit session")}
            </button>
            <button className="button button--quiet" onClick={onClose}>
              {p.c("Готово", "Done")}
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy}>
            <div className="editor-fields">
              <BudoSelect
                id="session-instructor"
                testId="session-instructor"
                label={p.c("Инструктор", "Instructor")}
                value={teacher}
                onChange={setTeacher}
                options={s.instructors.map((i) => ({
                  value: i.id,
                  label: p.person(s, i.id),
                }))}
                disabled={busy}
                popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              />
              <BudoSelect
                id="session-group"
                testId="session-group"
                label={p.c("Група", "Group")}
                value={groupId}
                onChange={setGroup}
                options={s.groups.map((g) => ({
                  value: g.id,
                  label: p.group(s, g.id),
                }))}
                disabled={busy}
                popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              />
              <BudoSelect
                id="session-zone"
                testId="session-zone"
                label={p.c("Татами", "Training space")}
                value={zoneId}
                onChange={setZone}
                options={s.zones.map((z) => ({
                  value: z.id,
                  label: p.zone(s, z.id),
                }))}
                disabled={busy}
                popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              />
              <BudoSelect
                id="session-practice"
                testId="session-practice"
                label={p.c("Практика", "Practice")}
                value={type}
                onChange={setType}
                options={["tai-jutsu", "jo", "bokken"].map((k) => ({
                  value: k,
                  label: p.practice(k),
                }))}
                disabled={busy}
                popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              />
              <label>
                {p.c("Начало", "Start")}
                <input
                  type="datetime-local"
                  required
                  data-testid="session-start"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label>
                {p.c("Край", "End")}
                <input
                  type="datetime-local"
                  required
                  data-testid="session-end"
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
              <BudoSelect
                id="session-pool"
                testId="session-pool"
                label={p.c("Оборудване", "Equipment")}
                value={pool}
                onChange={setPool}
                options={[
                  { value: "", label: p.c("Без оборудване", "No equipment") },
                  ...s.equipmentPools.map((x) => ({
                    value: x.id,
                    label:
                      x.equipmentType === "jo"
                        ? p.c("Джо", "Jo")
                        : p.c("Бокен", "Bokken"),
                  })),
                ]}
                disabled={busy}
                popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              />
              <label>
                {p.c("Необходими бройки", "Reserved quantity")}
                <input
                  data-testid="session-quantity"
                  type="number"
                  step="any"
                  required
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </label>
            </div>
            <p className="secondary-copy">
              {p.c(
                "Часовете са местни за семинара. Нов инструктор очаква потвърждение.",
                "Times are local to the seminar. A newly assigned instructor remains pending confirmation.",
              )}
            </p>
            <ResultNote />
            {good && (
              <p className="seminar-feedback" role="status">
                {p.c(
                  "Промените са запазени. Проверете програмата за отбелязани проблеми.",
                  "Changes saved. Check the program for any highlighted problems.",
                )}
              </p>
            )}
            <div className="sheet-actions">
              <button
                className="button button--primary"
                type="submit"
                data-testid="save-session"
              >
                {p.c("Запази промените", "Save changes")}
              </button>
              <button
                className="button button--secondary"
                type="button"
                onClick={onClose}
              >
                {p.c("Готово", "Done")}
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </>
  );
}
