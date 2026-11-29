import { supportsSelectTopLayer } from "../../../components/budoSelectOverlay.ts";
import { BudoSelect } from "../../../components/BudoSelect.tsx";
import { useEffect, useState } from "react";
import { CalendarDays, ChevronRight, UserRound } from "lucide-react";
import { useCopy, type Section } from "../providers/copy.ts";
import { useRuntime } from "../providers/runtime-port.ts";
import { PageHeader } from "../../../components/PageHeader.tsx";
import { Sheet, ResultNote } from "./Primitives.tsx";
export function ChangeDialog({
  instructorId,
  onClose,
  go,
}: {
  instructorId?: string;
  onClose: () => void;
  go: (s: Section) => void;
}) {
  const { view, send, busy } = useRuntime(),
    p = useCopy();
  const [id, setId] = useState(instructorId ?? ""),
    [scope, setScope] = useState("full"),
    [start, setStart] = useState(""),
    [end, setEnd] = useState(""),
    [requestedAt, setRequestedAt] = useState<number | null>(null);
  useEffect(() => {
    if (
      requestedAt !== null &&
      view &&
      view.now > requestedAt &&
      !busy &&
      (view.lastResult as { ok?: boolean } | null)?.ok === true
    ) {
      onClose();
      go("problems");
    }
  }, [view, busy, requestedAt, onClose, go]);
  if (!view) return null;
  const s = view.state.source;
  const locked = view.state.draftIds.length > 0;
  async function submit() {
    const interval =
      scope === "full"
        ? {
            startAt: `${s.event.startDate}T08:00:00+02:00`,
            endAt: `${s.event.endDate}T18:00:00+02:00`,
          }
        : scope === "day2"
          ? {
              startAt: `${s.event.endDate}T08:00:00+02:00`,
              endAt: `${s.event.endDate}T18:00:00+02:00`,
            }
          : { startAt: start + ":00+02:00", endAt: end + ":00+02:00" };
    setRequestedAt(view!.now);
    await send({
      op: "setChange",
      change: {
        ...view!.state.rootChange,
        instructorId: id || s.instructors[0]?.id,
        interval,
      },
    });
  }
  return (
    <Sheet
      title={p.c("Инструкторът е неналичен", "Instructor unavailable")}
      onClose={onClose}
    >
      <div className="sheet-intro">
        <h2>
          {p.c("Кой няма да може да участва?", "Who can no longer teach?")}
        </h2>
        <p>
          {p.c(
            "BudoGraph ще провери кои тренировки се нуждаят от внимание.",
            "BudoGraph will check which sessions need attention.",
          )}
        </p>
      </div>
      {locked ? (
        <p className="notice">
          {p.c(
            "Вече преглеждате решение. За друга начална промяна започнете нов пример от Помощ.",
            "A response is already under review. Start a new example from Help to choose another initial change.",
          )}
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy}>
            <div className="editor-fields editor-fields--single">
              <BudoSelect
                id="change-instructor"
                testId="change-instructor"
                label={p.c("Инструктор", "Instructor")}
                value={id || s.instructors[0]?.id}
                onChange={setId}
                options={s.instructors.map((i) => ({
                  value: i.id,
                  label: p.person(s, i.id),
                }))}
                disabled={busy}
                popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              />
              <BudoSelect
                id="change-scope"
                testId="change-scope"
                label={p.c(
                  "Кога е неналичен?",
                  "When is the instructor unavailable?",
                )}
                value={scope}
                onChange={setScope}
                options={[
                  {
                    value: "full",
                    label: p.c("През целия семинар", "Throughout the seminar"),
                  },
                  {
                    value: "day2",
                    label: p.c("Само през втория ден", "Day 2 only"),
                  },
                  {
                    value: "custom",
                    label: p.c(
                      "В избран от мен интервал",
                      "Choose a time interval",
                    ),
                  },
                ]}
                disabled={busy}
                popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              />
              {scope === "custom" && (
                <>
                  <label>
                    {p.c("От", "From")}
                    <input
                      required
                      data-testid="change-start"
                      type="datetime-local"
                      value={start}
                      onChange={(e) => setStart(e.target.value)}
                    />
                  </label>
                  <label>
                    {p.c("До", "Until")}
                    <input
                      required
                      data-testid="change-end"
                      type="datetime-local"
                      value={end}
                      onChange={(e) => setEnd(e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            <ResultNote />
            <div className="sheet-actions">
              <button
                className="button button--primary"
                data-testid="record-change"
                type="submit"
              >
                {p.c("Виж засегнатите тренировки", "See affected sessions")}
                <ChevronRight size={18} />
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={onClose}
              >
                {p.c("Отказ", "Cancel")}
              </button>
            </div>
            <p className="secondary-copy">
              {p.c(
                "Тренировките и резервациите се запазват.",
                "Sessions and reservations are retained.",
              )}
            </p>
          </fieldset>
        </form>
      )}
    </Sheet>
  );
}
export function People({
  onUnavailable,
  inspect,
}: {
  onUnavailable: (id: string) => void;
  inspect: (id: string) => void;
}) {
  const { view, send, busy } = useRuntime(),
    p = useCopy(),
    [selected, setSelected] = useState<string | null>(null);
  if (!view) return null;
  const s = view.state.source,
    person = selected ? s.instructors.find((x) => x.id === selected) : null;
  return (
    <div className="page">
      <PageHeader
        title={p.c("Инструктори и клубове", "Instructors and clubs")}
        description={p.c(
          "Хората, които водят тренировките.",
          "The people teaching at the seminar.",
        )}
      />
      <ul className="people-register" data-coach="people">
        {s.instructors.map((i) => {
          const assignments = s.relationships.filter(
            (r) => r.kind === "teaching_assignment" && r.instructorId === i.id,
          );
          return (
            <li key={i.id}>
              <span className="person-avatar" aria-hidden="true">
                {p
                  .person(s, i.id)
                  .split(" ")
                  .map((n) => n[0])
                  .join("")}
              </span>
              <div>
                <h2>{p.person(s, i.id)}</h2>
                <p>
                  {p.c("Инструктор по айкидо", "Aikido instructor")} ·{" "}
                  {p.c(
                    `${assignments.length} тренировки`,
                    `${assignments.length} sessions`,
                  )}
                </p>
              </div>
              <div className="person-actions">
                <button
                  className="button button--secondary"
                  data-testid={`person-${i.id}`}
                  onClick={() => setSelected(i.id)}
                >
                  <CalendarDays size={18} />
                  {p.c("Наличност и тренировки", "Availability and sessions")}
                </button>
                <button
                  className="text-button"
                  data-testid={`unavailable-${i.id}`}
                  onClick={() => onUnavailable(i.id)}
                >
                  {p.c("Отбележи неналичност", "Record unavailability")}
                  <ChevronRight size={17} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <section className="seminar-section">
        <h2>{p.c("Участващи клубове", "Participating clubs")}</h2>
        <ul className="club-register">
          {s.clubs.map((club) => (
            <li key={club.id}>
              <strong>{p.club(s, club.id)}</strong>
              <span>
                {s.relationships
                  .filter(
                    (r) =>
                      r.kind === "group_club_contribution" &&
                      r.clubId === club.id,
                  )
                  .map((r) =>
                    r.kind === "group_club_contribution"
                      ? p.group(s, r.groupId)
                      : "",
                  )
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
        <p className="secondary-copy">
          {p.c(
            "Клубовете участват чрез групите. Не е заявена пряка клубна принадлежност на инструкторите.",
            "Clubs contribute through groups. Direct instructor club membership is not recorded.",
          )}
        </p>
      </section>
      {person && (
        <Sheet title={p.person(s, person.id)} onClose={() => setSelected(null)}>
          <div className="sheet-intro">
            <h2>
              <UserRound size={22} /> {p.person(s, person.id)}
            </h2>
            <p>{p.c("Наличност за семинара", "Seminar availability")}</p>
          </div>
          <ul className="availability-list">
            {person.availability.length ? (
              person.availability.map((a, index) => (
                <li key={index}>
                  <strong>{p.date(a.interval.startAt)}</strong>
                  <span>{p.interval(a.interval)}</span>
                  <span>
                    {a.state === "available"
                      ? p.c("Свободен", "Available")
                      : a.state === "unavailable"
                        ? p.c("Неналичен", "Unavailable")
                        : p.c("Не е уточнено", "Unknown")}
                  </span>
                </li>
              ))
            ) : (
              <li>
                {p.c(
                  "Няма потвърдени свободни часове.",
                  "No confirmed availability.",
                )}
              </li>
            )}
          </ul>
          <h3 className="section-label">
            {p.c("Назначени тренировки", "Assigned sessions")}
          </h3>
          <ul className="simple-session-list">
            {s.relationships
              .filter(
                (r) =>
                  r.kind === "teaching_assignment" &&
                  r.instructorId === person.id,
              )
              .map((r, index) => {
                if (r.kind !== "teaching_assignment") return null;
                const session = s.sessions.find((x) => x.id === r.sessionId)!;
                return (
                  <li key={index}>
                    <button
                      className="text-button"
                      onClick={() => {
                        setSelected(null);
                        inspect(session.id);
                      }}
                    >
                      {p.training(s, session)}
                      <ChevronRight size={17} />
                    </button>
                    <span>
                      {p.date(session.interval.startAt)} ·{" "}
                      {p.interval(session.interval)} ·{" "}
                      {r.confirmation === "confirmed"
                        ? p.c("Потвърдено", "Confirmed")
                        : r.confirmation === "pending"
                          ? p.c("Очаква съгласие", "Pending consent")
                          : p.c("Отказано", "Declined")}
                    </span>
                  </li>
                );
              })}
          </ul>
          <details className="seminar-disclosure">
            <summary>
              {p.c(
                "Подготовка за практиките",
                "Declared practice capabilities",
              )}
            </summary>
            <ul>
              {person.capabilities.map((a) => (
                <li key={a.practiceType}>
                  {p.practice(a.practiceType)} ·{" "}
                  {a.allowedGroupIds.map((g) => p.group(s, g)).join(", ")} ·{" "}
                  {a.evidenceState === "synthetic-confirmed"
                    ? p.c("Заявено в примера", "Declared in this example")
                    : p.c("Не е потвърдено", "Unconfirmed")}
                </li>
              ))}
            </ul>
          </details>
          <details className="seminar-disclosure">
            <summary>
              {p.c(
                "Промени наличността в учебния пример",
                "Edit availability in this example",
              )}
            </summary>
            <p>
              {p.c(
                "Премахнете потвърдените часове, за да покажете непълни или променени данни.",
                "Remove confirmed hours to demonstrate incomplete or changed information.",
              )}
            </p>
            <button
              className="button button--secondary"
              data-testid={`unknown-${person.id}`}
              disabled={busy}
              onClick={() => {
                const raw = JSON.parse(JSON.stringify(s)) as {
                  instructors: { id: string; availability: unknown[] }[];
                };
                raw.instructors.find((i) => i.id === person.id)!.availability =
                  [];
                void send({ op: "edit", snapshot: raw });
              }}
            >
              {p.c("Няма потвърдени часове", "Clear confirmed availability")}
            </button>
            <ResultNote />
          </details>
          <div className="sheet-actions">
            <button
              className="button button--primary"
              onClick={() => {
                setSelected(null);
                onUnavailable(person.id);
              }}
            >
              {p.c("Отбележи неналичност", "Record unavailability")}
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
