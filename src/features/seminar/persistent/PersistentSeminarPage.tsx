import {
  operationsFor,
  practices,
  spaces,
  type SpaceType,
  type PracticeType,
} from "../../../../server/src/events/training-catalog.ts";
import { resolveProfile } from "../../../../server/src/events/domain-profiles.ts";
import { ContextHelp } from "../../../components/ContextHelp.tsx";
import type { HelpTopic } from "../../../components/helpContent.ts";
import { EventLocalDateTime } from "../../../components/EventLocalDateTime.tsx";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  Plus,
  UserRound,
  Users,
  Clock3,
  AlertCircle,
  HelpCircle,
} from "lucide-react";
import { PageHeader } from "../../../components/PageHeader.tsx";
import { BudoSelect } from "../../../components/BudoSelect.tsx";
import { Sheet } from "../features/Primitives.tsx";
import { useI18n } from "../../../i18n/index.ts";
import { seminarRequest, SeminarFailure } from "./api.ts";
import { auth, useAuth } from "../../../auth/runtime.ts";
import { EntityEditor } from "./EntityEditor.tsx";
import type { SeminarView, Collection, Proposal, Session } from "./types.ts";
import "../seminar.css";
import "./persistent.css";
// Local ownership of Seminar reads and writes. Cancellation is only an
// optimization: generation, identity epoch and revision checks remain decisive.
type SeminarOperation = { generation: number; authRevision: number };
type SeminarRead = SeminarOperation & {
  controller: AbortController;
  promise: Promise<void> | null;
};
class SeminarRequestScope {
  active = false;
  private generation = 0;
  private revision = -1;
  private read: SeminarRead | null = null;
  private mutation: SeminarOperation | null = null;
  constructor(private readonly eventId: string) {}
  activate() {
    this.active = true;
    ++this.generation;
  }
  invalidateRead() {
    ++this.generation;
    this.read?.controller.abort();
    this.read = null;
  }
  dispose() {
    this.active = false;
    this.invalidateRead();
    this.mutation = null;
  }
  beginRead(authRevision: number): SeminarRead | null {
    if (!this.active || this.mutation) return null;
    if (this.read?.authRevision === authRevision) return this.read;
    this.invalidateRead();
    return (this.read = {
      generation: this.generation,
      authRevision,
      controller: new AbortController(),
      promise: null,
    });
  }
  finishRead(operation: SeminarRead) {
    if (this.read === operation) this.read = null;
  }
  beginMutation(authRevision: number): SeminarOperation | null {
    if (!this.active || this.mutation) return null;
    this.invalidateRead();
    return (this.mutation = { generation: this.generation, authRevision });
  }
  finishMutation(operation: SeminarOperation) {
    if (!this.active || this.mutation !== operation) return false;
    this.mutation = null;
    return true;
  }
  isCurrent(operation: SeminarOperation, authRevision: number) {
    return (
      this.active &&
      operation.generation === this.generation &&
      operation.authRevision === authRevision
    );
  }
  acceptRevision(view: SeminarView) {
    if (
      view.event.id !== this.eventId ||
      !Number.isSafeInteger(view.revision) ||
      view.revision < 0
    )
      throw new Error("Invalid Seminar response");
    if (view.revision < this.revision) return false;
    this.revision = view.revision;
    return true;
  }
}
type Tab = "program" | "people" | "resources" | "problems" | "history" | "help";
export function PersistentSeminarPage({ eventId }: { eventId: string }) {
  const identity = useAuth();
  const userId = identity.user?.id ?? "";
  return (
    <SeminarWorkspace
      key={`${userId}:${eventId}`}
      eventId={eventId}
      userId={userId}
      verified={identity.status === "authenticated"}
    />
  );
}
function SeminarWorkspace({
  eventId,
  userId,
  verified,
}: {
  eventId: string;
  userId: string;
  verified: boolean;
}) {
  const { language } = useI18n(),
    c = (bg: string, en: string) => (language === "bg" ? bg : en);
  const [view, setView] = useState<SeminarView | null>(null),
    [tab, setTab] = useState<Tab>("program"),
    [day, setDay] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [saved, setSaved] = useState(false);
  const [editor, setEditor] = useState<{
      kind: Collection;
      id: string | null;
    } | null>(null),
    [unavailable, setUnavailable] = useState(false);
  const [requests] = useState(() => new SeminarRequestScope(eventId));
  const applyAttempts = useRef<Record<string, Record<string, unknown>>>({});
  const explain = (code: string) =>
    code === "INVALID_SHARED_ZONE"
      ? c(
          "Изберете основна площ с достатъчен капацитет. Верижното свързване е недопустимо.",
          "Choose a primary space of sufficient capacity. Chained aliases are invalid.",
        )
      : code === "CONTRACT_LOCKED"
        ? c(
            "Вече има започнати регистрации. Преди потвърждаване променяйте само наличности, резервации и капацитет. След промяна прегледайте списъка отново.",
            "Registration has started. Before confirmation, edit only supplies, reservations and capacity. Review the roster again after changes.",
          )
      : code === "PORTAL_SCOPE_LOCKED"
        ? c(
            "Тази програма вече използва портала. Запазете досегашните практики и полета.",
            "This program already uses the portal. Keep its original practice and field set.",
          )
        : code === "DERIVED_WRITER_BLOCKED"
          ? c(
              "Групата се управлява чрез потвърдения списък. За промяна на броя отворете управлението на участниците.",
              "The confirmed roster controls this group. To change the count, open participant management.",
            )
          : [
                "STALE_SOURCE",
                "STALE_DRAFT",
                "STALE_APPROVAL",
                "EXPIRED_REVIEW",
              ].includes(code)
            ? c(
                "Данните са променени или предложението е изтекло. Презаредете и прегледайте актуалното състояние.",
                "The data changed or the proposal expired. Reload and review the current state.",
              )
            : code.startsWith("REFERENCED") || code === "MISSING_REFERENCE"
              ? c(
                  "Записът е свързан с друга част на програмата или историята. Проверете връзките.",
                  "This record is linked to the program or its history. Review the relationships.",
                )
              : code === "AMBIGUOUS_OR_INVALID_LOCAL_TIME"
                ? c(
                    "Часът не съществува или е двусмислен при смяна на часовото време. Изберете друг час.",
                    "This local time is nonexistent or ambiguous at a clock change. Choose another time.",
                  )
                : code === "CONSENT_PENDING" || code === "BLOCKED"
                  ? c(
                      "Нужно е съгласие за всяко назначение и разрешаване на всички условия.",
                      "Each assignment needs consent and all blocking conditions must be resolved.",
                    )
                  : code === "INCOMPLETE_PROGRAM"
                    ? c(
                        "Проверете назначенията и нерешените изисквания на тренировките преди изчисление.",
                        "Check missing assignments and unresolved session requirements before analysis.",
                      )
                    : [
                          "FORBIDDEN",
                          "NOT_FOUND",
                          "SEMINAR_NOT_ENABLED",
                        ].includes(code)
                      ? c(
                          "Нямате достъп до този семинар.",
                          "You cannot access this seminar.",
                        )
                      : c(
                          "Промяната не е потвърдена. Проверете стойностите, датите и връзките. При проблем с връзката презаредете данните.",
                          "The change was not confirmed. Check values, dates and relationships. If the connection failed, reload the data.",
                        );
  const load = useCallback(
    (failureMessage: string): Promise<void> => {
      if (!auth.isVerified() || auth.getSnapshot().user?.id !== userId)
        return Promise.resolve();
      const operation = requests.beginRead(auth.getRevision());
      if (!operation) return Promise.resolve();
      if (operation.promise) return operation.promise;
      const applicable = () =>
        requests.isCurrent(operation, auth.getRevision()) &&
        auth.getSnapshot().user?.id === userId;
      operation.promise = (async () => {
        try {
          const result = await seminarRequest(
            eventId,
            "",
            undefined,
            "GET",
            operation.controller.signal,
          );
          if (
            applicable() &&
            "enabled" in result &&
            result.enabled &&
            requests.acceptRevision(result)
          ) {
            setView(result);
            setError(null);
          }
        } catch {
          if (applicable() && !operation.controller.signal.aborted)
            setError(failureMessage);
        } finally {
          requests.finishRead(operation);
        }
      })();
      return operation.promise;
    },
    [eventId, userId, requests],
  );
  useEffect(() => {
    requests.activate();
    let revision = auth.getRevision();
    const unsubscribe = auth.subscribe(() => {
      if (revision !== auth.getRevision()) {
        revision = auth.getRevision();
        requests.invalidateRead();
      }
    });
    return () => {
      unsubscribe();
      requests.dispose();
    };
  }, [requests]);
  const needsInitialLoad = view === null;
  const initialLoadError = c(
    "Семинарът не се зареди. Опитайте отново.",
    "The seminar could not load. Try again.",
  );
  useEffect(() => {
    if (verified && needsInitialLoad) void load(initialLoadError);
  }, [load, verified, needsInitialLoad, initialLoadError]);
  async function mutate(
    path: string,
    body: Record<string, unknown>,
    method = "POST",
  ) {
    if (!auth.isVerified() || auth.getSnapshot().user?.id !== userId)
      return false;
    const operation = requests.beginMutation(auth.getRevision());
    if (!operation) return false;
    const applicable = () =>
      requests.isCurrent(operation, auth.getRevision()) &&
      auth.getSnapshot().user?.id === userId;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      const result = await seminarRequest(eventId, path, body, method);
      if (!applicable()) return false;
      const next =
        "view" in result
          ? result.view
          : "enabled" in result && result.enabled
            ? result
            : null;
      if (!next || !requests.acceptRevision(next))
        throw new Error("Invalid response");
      setView(next);
      window.dispatchEvent(new Event("budograph:program-saved"));
      setSaved(true);
      return true;
    } catch (e) {
      if (applicable())
        setError(explain(e instanceof SeminarFailure ? e.code : "UNAVAILABLE"));
      return false;
    } finally {
      // Only this owned write may release its busy state. A former lifetime
      // cannot release the slot of a newer operation or replay a write.
      if (requests.finishMutation(operation)) setBusy(false);
    }
  }
  const titles: Record<Collection, string> = {
    instructors: c("Инструктори", "Instructors"),
    clubs: c("Клубове", "Clubs"),
    groups: c("Групи", "Groups"),
    zones: c("Тренировъчни площи", "Training spaces"),
    equipmentPools: c("Оборудване", "Equipment"),
    sessions: c("Тренировки", "Sessions"),
  };
  const status = (outcome: string) =>
    outcome === "constraints_satisfied"
      ? c("Няма известни конфликти", "No known conflicts")
      : outcome === "conflict"
        ? c("Има конфликт", "Conflicts found")
        : c("Нужна е още информация", "More information needed");
  const practice = (id: PracticeType) =>
    practices[id][language === "bg" ? 0 : 1];
  if (!view)
    return (
      <div className="page">
        <PageHeader title={c("Семинар", "Seminar operations")} description="" />
        <p role={error ? "alert" : "status"}>
          {error ?? c("Зареждане…", "Loading…")}
        </p>
        {error && (
          <button
            className="button button--secondary"
            onClick={() => void load(initialLoadError)}
          >
            {c("Опитай отново", "Try again")}
          </button>
        )}
      </div>
    );
  const p = view.program,
    currentDay = day || view.event.startDate,
    items = p.sessions
      .filter((s) => s.startLocal.startsWith(currentDay))
      .sort((a, b) => a.startLocal.localeCompare(b.startLocal));
  const person = (id: string | null) =>
    p.instructors.find((x) => x.id === id)?.label ??
    c("Не е уточнен", "Not specified");
  const sessionName = (id: string) =>
    p.sessions.find((x) => x.id === id)?.title ??
    c("Тренировка от историята", "Historical session");
  const taskName = (id: string) =>
    view.tasks.find((x) => x.id === id)?.title ??
    c("Свързана задача", "Linked task");
  const groupName = (id: string) =>
    p.groups.find((x) => x.id === id)?.label ?? c("Група", "Group");
  const profile = resolveProfile(view.event.profile);
  const label = (id: string) =>
    [...p.groups, ...p.instructors, ...p.equipmentPools, ...p.zones].find(
      (x) => x.id === id,
    )?.label;
  const fact = (value?: string) =>
    value && Object.hasOwn(spaces, value)
      ? spaces[value as SpaceType][language === "bg" ? 0 : 1]
      : (value ?? c("неизвестно", "unknown"));
  const entityList = (kind: Collection) => (
    <section className="ps-section" key={kind}>
      <div className="ps-section-heading">
        <h2 aria-label={titles[kind]}>
          {titles[kind]}{" "}
          <ContextHelp
            topic={
              (
                {
                  instructors: "capability",
                  clubs: "clubs",
                  groups: "groups",
                  zones: "capacity",
                  equipmentPools: "equipment",
                  sessions: "program",
                } as const
              )[kind]
            }
          />
        </h2>
        <button
          disabled={busy}
          className="button button--secondary"
          onClick={() => setEditor({ kind, id: null })}
        >
          <Plus size={18} />
          {c("Добави", "Add")}
        </button>
      </div>
      {p[kind].length ? (
        <div className="ps-cards">
          {p[kind].map((entity) => (
            <button
              className="ps-card"
              key={entity.id}
              onClick={() => setEditor({ kind, id: entity.id })}
            >
              <strong>{"label" in entity ? entity.label : entity.title}</strong>
              <span>
                {"expectedHeadcount" in entity
                  ? `${entity.expectedHeadcount} ${c("участници", "participants")}`
                  : "configuredCapacity" in entity
                    ? `${c("Капацитет", "Capacity")}: ${entity.configuredCapacity}`
                    : "totalUnits" in entity
                      ? entity.supplyUnknown
                        ? c("Непроверена наличност", "Unconfirmed stock")
                        : `${c("Налични", "Available")} · ${entity.totalUnits - entity.unavailableUnits}`
                      : "availability" in entity
                        ? `${entity.availability.length} ${c("интервала на наличност", "availability intervals")}`
                        : c("Преглед и редакция", "View and edit")}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="ps-empty">
          {c(
            "Все още няма записи. Добавете свои данни, за да създадете програмата.",
            "No records yet. Add your own data to build the program.",
          )}
        </p>
      )}
    </section>
  );
  const columns = [
    ...p.zones,
    ...(items.some((x) => !x.zoneId)
      ? [{ id: "", label: c("Без уточнено място", "Space not specified") }]
      : []),
  ];
  const gridStyle = {
    gridTemplateColumns: `76px repeat(${Math.max(1, columns.length)},minmax(0,1fr))`,
  };
  const tile = (s: Session) => (
    <button
      className="session-tile"
      key={s.id}
      data-testid="ps-session-tile"
      onClick={() => setEditor({ kind: "sessions", id: s.id })}
    >
      <span className="session-tile__time">
        <Clock3 size={16} />
        {s.startLocal.slice(11)}–{s.endLocal.slice(11)}
      </span>
      <strong>{s.title}</strong>
      <span>
        {practice(s.practiceType)} ·{" "}
        {p.zones.find((z) => z.id === s.zoneId)?.label ??
          c("Без място", "No space")}
      </span>
      <span>
        <UserRound size={16} />
        {person(s.instructorId)}
      </span>
      <span>
        <Users size={16} />
        {s.groupIds.map(groupName).join(", ") || c("Без група", "No group")}
      </span>
      {view.validation.draftSessionIds.includes(s.id) && (
        <span>{c("Чернова — непълни данни", "Draft — incomplete data")}</span>
      )}
      {view.validation.findings.some((f) => f.sessionIds.includes(s.id)) && (
        <span className="session-attention">
          <AlertCircle size={16} />
          {c("Нужен е преглед", "Review needed")}
        </span>
      )}
    </button>
  );
  const respond = (r: Proposal, op: string, extra: Record<string, unknown>) =>
    mutate(`/proposals/${r.id}/${op}`, {
      expectedRevision: view.revision,
      expectedResponseVersion: r.version,
      proposalDigest: r.preview.digest,
      ...extra,
    });
  const finding = (code: string) =>
    (
      ({
        SUPERVISION_UNCONFIRMED: c(
          "Опишете надзора за спаринга и потвърдете правилата.",
          "Specify sparring supervision and confirm the policy.",
        ),
        SPACE_BLOCKED: c(
          "Площта е недостъпна. Сменете интервала или площта.",
          "Space unavailable. Change time or space.",
        ),
        SPACE_TYPE_UNKNOWN: c("Задайте вида на площта.", "Set the space type."),
        SPACE_TYPE_MISMATCH: c(
          "Изберете подходящ вид площ.",
          "Choose the required space type.",
        ),
        SHARED_SEGMENT_OCCUPANCY: c(
          "Зоните заемат една и съща площ. Разделете часовете.",
          "Zones share an exclusive area. Separate their times.",
        ),
        ELIGIBILITY_UNKNOWN: c(
          "Попълнете липсващото условие за групата.",
          "Supply the missing group label.",
        ),
        ELIGIBILITY_MISMATCH: c(
          "Избраната група не отговаря на условието. Прегледайте избора.",
          "Group condition mismatch. Review the selected group.",
        ),
        SUPPLY_UNKNOWN: c(
          "Проверете наличността на общия ресурс.",
          "Verify shared stock.",
        ),
        EQUIPMENT_DEMAND_UNKNOWN: c(
          "Потвърдете състава, за да се изчисли нуждата.",
          "Confirm group composition to calculate demand.",
        ),
        CAPACITY_UNKNOWN: c(
          "Потвърдете броя за проверка на капацитета.",
          "Confirm counts for the capacity check.",
        ),
        RESERVATION_SHORTFALL: c(
          "Увеличете резервацията или променете тренировката.",
          "Increase the reservation or revise the session.",
        ),
        AVAILABILITY_UNKNOWN: c(
          "Уточнете наличността на инструктора.",
          "Confirm instructor availability.",
        ),
        AVAILABILITY_CONTRADICTORY: c(
          "Премахнете противоречивите интервали.",
          "Resolve contradictory availability windows.",
        ),
        CLUB_CONFIRMATION_UNKNOWN: c(
          "Потвърдете участието на клуба.",
          "Confirm club participation.",
        ),
        CLUB_DECLINED: c(
          "Клубът е отказал участие. Прегледайте групата.",
          "Club declined. Review the group.",
        ),
        INSTRUCTOR_OVERLAP: c(
          "Инструкторът води друга тренировка по същото време.",
          "The instructor has overlapping sessions.",
        ),
        GROUP_OVERLAP: c(
          "Групата има едновременни тренировки.",
          "The group has overlapping sessions.",
        ),
        ZONE_OCCUPANCY: c(
          "Тренировъчната площ е заета от две тренировки.",
          "Two sessions use the same training space.",
        ),
        CAPACITY_EXCEEDED: c(
          "Броят участници надвишава капацитета.",
          "Participant count exceeds space capacity.",
        ),
        EQUIPMENT_OVERLOAD: c(
          "Наличното оборудване не достига.",
          "Available equipment is insufficient.",
        ),
        EQUIPMENT_REQUIREMENT_SHORTFALL: c(
          "Резервирайте необходимото оборудване за всички участници.",
          "Reserve the required equipment for all participants.",
        ),
        CAPABILITY_GROUP_MISMATCH: c(
          "Подготовката на инструктора не обхваща избраната група.",
          "The declared teaching scope does not cover this group.",
        ),
        INSTRUCTOR_UNAVAILABLE: c(
          "Инструкторът е неналичен в този интервал.",
          "The instructor is unavailable during this interval.",
        ),
        ASSIGNMENT_PENDING: c(
          "Назначението очаква потвърждение.",
          "The assignment needs confirmation.",
        ),
        LEAD_UNCONFIRMED: c(
          "Водещият инструктор не е потвърден.",
          "The lead instructor is unconfirmed.",
        ),
        GROUP_COMPOSITION_UNKNOWN: c(
          "Уточнете броя и състава на групата.",
          "Confirm group count and composition.",
        ),
        AVAILABILITY_MISSING: c(
          "Добавете наличност за инструктора.",
          "Add instructor availability.",
        ),
        ZONE_AVAILABILITY_UNKNOWN: c(
          "Добавете наличност за тренировъчната площ.",
          "Add training-space availability.",
        ),
        CAPABILITY_UNKNOWN: c(
          "Уточнете и потвърдете подготовката на инструктора.",
          "Specify and confirm the instructor teaching scope.",
        ),
        INSTRUCTOR_BREAK: c(
          "Инструкторът се нуждае от повече време между тренировките.",
          "The instructor needs a longer break.",
        ),
        GROUP_BREAK: c(
          "Групата се нуждае от повече време между тренировките.",
          "The group needs a longer break.",
        ),
      }) as Record<string, string>
    )[code] ??
    c(
      "Проверете наличността, потвържденията и времевите буфери за посочените тренировки.",
      "Review availability, confirmations and turnaround buffers for these sessions.",
    );
  return (
    <div className="seminar-preview ps-persistent">
      <div className="page">
        <PageHeader
          title={c("Тренировъчна програма", "Training program")}
          help="program"
          description={`${view.event.name} · ${view.event.startDate
            .split("-")
            .reverse()
            .join(language === "bg" ? "." : "/")} – ${view.event.endDate
            .split("-")
            .reverse()
            .join(language === "bg" ? "." : "/")} · ${view.event.timezone}`}
          actions={
            <>
              <button
                className="button button--secondary"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  void load(explain("UNAVAILABLE"));
                }}
              >
                {c("Презареди", "Reload")}
              </button>
              <button
                className="button button--primary"
                disabled={busy}
                data-testid="ps-add-session"
                onClick={() => setEditor({ kind: "sessions", id: null })}
              >
                <Plus size={18} />
                {c("Добави тренировка", "Add session")}
              </button>
            </>
          }
        />
        <nav className="ps-tabs" aria-label={c("Семинар", "Seminar")}>
          {(
            [
              "program",
              "people",
              "resources",
              "problems",
              "history",
              "help",
            ] as Tab[]
          ).map((value) => (
            <button
              key={value}
              className={`button ${tab === value ? "button--primary" : "button--quiet"}`}
              aria-current={tab === value ? "page" : undefined}
              onClick={() => setTab(value)}
            >
              {
                {
                  program: c("Програма", "Program"),
                  people: c("Хора и групи", "People and groups"),
                  resources: c("Ресурси", "Resources"),
                  problems: c("Проблеми и решения", "Problems and responses"),
                  history: c("История", "History"),
                  help: c("Помощ", "Help"),
                }[value]
              }
            </button>
          ))}
        </nav>
        {profile && (
          <p className="ps-scope">
            <strong>
              {profile.name[language]} v{profile.version}
            </strong>{" "}
            ·{" "}
            {c("За регистрация подгответе до две потвърдени групи и до шест занятия в общ блок.", "For registration, prepare up to two confirmed groups and six sessions in a single block.")}
          </p>
        )}
        <div aria-live="polite" className="ps-feedback">
          <span>
            {busy
              ? c("Запазване…", "Saving…")
              : saved
                ? c("Запазено в сървъра.", "Saved by the server.")
                : ""}
          </span>{" "}
          <strong>{status(view.validation.outcome)}</strong>
        </div>
        {error && (
          <p role="alert" className="seminar-feedback seminar-feedback--error">
            {error}
          </p>
        )}
        {tab === "program" && (
          <>
            <div className="program-controls">
              <label>
                {c("Дата", "Date")}
                <input
                  type="date"
                  min={view.event.startDate}
                  max={view.event.endDate}
                  value={currentDay}
                  onChange={(e) => setDay(e.target.value)}
                />
              </label>
              <button
                className="button button--secondary"
                onClick={() => setUnavailable(true)}
                disabled={busy || !p.instructors.length}
              >
                {c("Инструктор е неналичен", "Instructor unavailable")}
              </button>
            </div>
            {!p.sessions.length && (
              <div className="ps-empty">
                <h2>{c("Започнете своята програма", "Build your program")}</h2>
                <p>
                  {c(
                    "Добавете клубове и групи, инструктори, тренировъчни площи и оборудване. След това създайте първата тренировка. Можете да запазвате непълни чернови.",
                    "Add clubs and groups, instructors, training spaces and equipment. Then create your first session. You can save incomplete drafts.",
                  )}
                </p>
                <button
                  className="button button--secondary"
                  onClick={() => setTab("people")}
                >
                  {c("Добави хора и групи", "Add people and groups")}
                </button>
              </div>
            )}
            <div className="seminar-schedule ps-schedule">
              <div className="schedule-head" style={gridStyle}>
                <span>{c("Час", "Time")}</span>
                {columns.map((z) => (
                  <strong key={z.id}>{z.label}</strong>
                ))}
              </div>
              {[...new Set(items.map((x) => x.startLocal))].map((start) => (
                <div className="schedule-slot" key={start} style={gridStyle}>
                  <div className="schedule-time">
                    <Clock3 size={17} />
                    <time>{start.slice(11)}</time>
                  </div>
                  {columns.map((z) => (
                    <div className="schedule-cell" key={z.id}>
                      {items
                        .filter(
                          (x) =>
                            x.startLocal === start && (x.zoneId ?? "") === z.id,
                        )
                        .map(tile)}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            {p.sessions.length > 0 && !items.length && (
              <p className="ps-empty">
                {c(
                  "Няма тренировки за тази дата.",
                  "No sessions on this date.",
                )}
              </p>
            )}
          </>
        )}
        {tab === "people" &&
          (["clubs", "groups", "instructors"] as Collection[]).map(entityList)}
        {tab === "resources" && (
          <>
            {(["zones", "equipmentPools"] as Collection[]).map(entityList)}
            <Policy
              key={view.revision}
              view={view}
              busy={busy}
              save={(policy) =>
                mutate(
                  "/policy",
                  { expectedRevision: view.revision, policy },
                  "PUT",
                )
              }
            />
          </>
        )}
        {tab === "problems" && (
          <>
            <section className="ps-section">
              <div className="ps-section-heading">
                <h2 aria-label={status(view.validation.outcome)}>
                  {status(view.validation.outcome)}{" "}
                  <ContextHelp topic="conflicts" />
                </h2>
                <button
                  className="button button--primary"
                  disabled={busy || !p.instructors.length}
                  onClick={() => setUnavailable(true)}
                >
                  {c("Инструктор е неналичен", "Instructor unavailable")}
                </button>
              </div>
              {view.validation.empty && (
                <p>
                  {c(
                    "Програмата е празна. Все още няма тренировки за проверка.",
                    "The program is empty. There are no sessions to validate yet.",
                  )}
                </p>
              )}
              {view.validation.draftSessionIds.map((id) => (
                <p key={id}>
                  {sessionName(id)}:{" "}
                  {c(
                    "попълнете инструктор, група и място.",
                    "complete instructor, group and space.",
                  )}
                </p>
              ))}
              {view.validation.warnings?.map((w) => (
                <p key={w.sessionId}>
                  {c("Лична проверка на екипировката", "Personal kit check")} ·{" "}
                  {sessionName(w.sessionId)} · {w.text}
                </p>
              ))}
              {!!view.validation.demands?.length && (
                <details className="ps-loads">
                  <summary>
                    {c(
                      "Разчет на общите ресурси",
                      "Shared resource calculation",
                    )}
                  </summary>
                  {view.validation.demands.map((d) => (
                    <p key={d.sessionId + d.poolId}>
                      <strong>
                        {sessionName(d.sessionId)} · {label(d.poolId)}
                      </strong>{" "}
                      · {c("по правило", "by rule")} {d.required ?? "—"} ·{" "}
                      {c("резервирани", "reserved")} {d.reserved} ·{" "}
                      {c("налични", "available")} {d.available ?? "?"}
                    </p>
                  ))}
                  <p>
                    {c(
                      "Тире означава липсващо правило или неизчислена нужда. Личната екипировка не намалява общата нужда.",
                      "A dash means no extra rule or unknown demand. Personal kit does not reduce shared requirements.",
                    )}
                  </p>
                </details>
              )}
              <ul className="seminar-findings">
                {view.validation.findings.map((f, i) => (
                  <li key={i}>
                    <AlertCircle size={20} />
                    <div>
                      <strong>
                        {f.status === "conflict"
                          ? c("Конфликт", "Conflict")
                          : c("Нужна е проверка", "Review needed")}
                      </strong>{" "}
                      · {finding(f.code)}
                      <p>{f.entityIds.map(label).filter(Boolean).join(", ")}</p>
                      {f.expectedLabel && (
                        <p>
                          {f.dimension
                            ? (
                                {
                                  experience: c("Опит", "Experience"),
                                  rank: c("Степен", "Rank"),
                                  weightBand: c("Теглова група", "Weight band"),
                                  mode: c("Режим", "Mode"),
                                } as Record<string, string>
                              )[f.dimension]
                            : c("Площ", "Space")}{" "}
                          ·{" "}
                          {f.dimension
                            ? (f.observedLabel ?? "?")
                            : fact(f.observedLabel)}{" "}
                          →{" "}
                          {f.dimension
                            ? f.expectedLabel
                            : fact(f.expectedLabel)}
                        </p>
                      )}
                      {f.actual !== undefined && (
                        <p>
                          {c("Зададени", "Assigned")} {f.actual} ·{" "}
                          {f.code === "CAPACITY_EXCEEDED"
                            ? c("капацитет", "capacity")
                            : c("нужни", "required")}{" "}
                          {f.required}
                        </p>
                      )}
                      {f.totalDemand !== undefined && (
                        <p>
                          {c("Необходими", "Required")} {f.totalDemand} ·{" "}
                          {c("налични", "available")} {f.availableSupply} ·{" "}
                          {c("недостиг", "shortage")} {f.deficit}
                        </p>
                      )}
                      <p>{f.sessionIds.map(sessionName).join(", ")}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            <TaskLinks view={view} busy={busy} mutate={mutate} />
            {view.responses.map((r) => (
              <section className="ps-section ps-proposal" key={r.id}>
                <h2
                  aria-label={`${c("Неналичност:", "Unavailable:")} ${person(r.change.instructorId)}`}
                >
                  {c("Неналичност:", "Unavailable:")}{" "}
                  {person(r.change.instructorId)} <ContextHelp topic="impact" />
                </h2>
                <p>
                  {new Intl.DateTimeFormat(
                    language === "bg" ? "bg-BG" : "en-GB",
                    {
                      timeZone: view.event.timezone,
                      dateStyle: "medium",
                      timeStyle: "short",
                    },
                  ).format(new Date(r.change.interval.startAt))}
                </p>
                <p>
                  {r.preview.workflowStatus === "applied"
                    ? c(
                        "Промяната е приложена и запазена.",
                        "The response was applied and saved.",
                      )
                    : r.stale
                      ? c(
                          "Предложението е остаряло. Генерирайте ново след преглед на програмата.",
                          "This proposal is stale. Review the program and generate another.",
                        )
                      : c(
                          "Предложение за преглед — не е автоматично одобрено.",
                          "Proposal for review — not automatically approved.",
                        )}
                </p>
                <h3>
                  {c(
                    "Засегнати тренировки и групи",
                    "Affected sessions and groups",
                  )}
                </h3>
                <ul>
                  {r.impact.directSessionIds.map((id) => (
                    <li key={id}>{sessionName(id)}</li>
                  ))}
                </ul>
                <p>{r.impact.affectedGroupIds?.map(groupName).join(", ")}</p>
                {r.impact.contextOnly && (
                  <p>
                    {c(
                      "Свързани площи и ресурси",
                      "Related spaces and resources",
                    )}{" "}
                    ·{" "}
                    {[
                      ...r.impact.contextOnly.zoneIds,
                      ...r.impact.contextOnly.equipmentPoolIds,
                    ]
                      .map(label)
                      .filter(Boolean)
                      .join(", ") || "—"}
                  </p>
                )}
                <p>
                  {c(
                    "Индивидуалното отражение върху участниците не е изчислено.",
                    "Individual participant impact was not computed.",
                  )}
                </p>
                <h3>
                  {c(
                    "Организационни задачи за преглед",
                    "Organizational tasks requiring review",
                  )}
                </h3>
                <p>
                  {r.impact.reviewTaskIds.map(taskName).join(", ") ||
                    c(
                      "Няма изрично свързани задачи.",
                      "No explicitly linked tasks.",
                    )}
                </p>
                <p className="secondary-copy">
                  {c(
                    "Причина: неналичен инструктор → назначена тренировка → изрично свързана задача → зададена зависимост. Статусите на задачите не се променят. Споделеното оборудване и място не разпространяват тази промяна.",
                    "Cause: unavailable instructor → assigned session → explicitly linked task → configured dependency. Task statuses remain unchanged. Shared equipment and spaces do not propagate this change.",
                  )}
                </p>
                <div className="help-label">
                  <strong>
                    {c("Предложени назначения", "Proposed assignments")}
                  </strong>
                  <ContextHelp topic="replacements" />
                </div>
                <ul>
                  {r.preview.beforeAfter.map((a) => (
                    <li key={a.sessionId}>
                      {sessionName(a.sessionId)}: {person(a.beforeInstructorId)}{" "}
                      → <strong>{person(a.afterInstructorId)}</strong>
                    </li>
                  ))}
                </ul>
                {r.preview.plan.blockingReasons.length > 0 && (
                  <p>
                    {c(
                      "Няма потвърдено изпълнимо решение за цялата програма. Проверете конфликтите, наличността и подготовката на заместниците.",
                      "There is no confirmed feasible response for the whole program. Review conflicts, availability and replacement teaching scope.",
                    )}
                  </p>
                )}
                {!r.stale && r.preview.workflowStatus !== "applied" && (
                  <>
                    <p>
                      {c(
                        "Съгласието се записва от организатора като уверение за разговор извън BudoGraph. Това не е независимо удостоверено потвърждение от инструктора.",
                        "Consent is recorded by the Organizer as an attestation of a conversation outside BudoGraph. It is not independently authenticated instructor confirmation.",
                      )}
                    </p>
                    {r.preview.requiredConsent.map((req) => (
                      <Consent
                        key={req.sessionId}
                        label={`${sessionName(req.sessionId)} · ${person(req.instructorId)}`}
                        current={
                          r.preview.recordedConsent.find(
                            (e) => e.sessionId === req.sessionId,
                          )?.decision
                        }
                        busy={busy}
                        save={(decision, note) =>
                          respond(r, "consent", {
                            sessionId: req.sessionId,
                            decision,
                            note,
                          })
                        }
                      />
                    ))}
                    <div className="help-label">
                      <strong>
                        {c("Одобрение и прилагане", "Approval and application")}
                      </strong>
                      <ContextHelp topic="approval" />
                    </div>
                    <div className="sheet-actions">
                      <button
                        className="button button--secondary"
                        disabled={
                          busy || !r.preview.approvalEligibility.eligible
                        }
                        onClick={() =>
                          void respond(r, "approve", { approve: true })
                        }
                      >
                        {c(
                          "Одобрявам точно това предложение",
                          "Approve this exact proposal",
                        )}
                      </button>
                      <button
                        className="button button--primary"
                        disabled={busy || !r.approval}
                        onClick={() => {
                          if (r.approval) {
                            const key = r.id + ":" + r.approval.id;
                            const prior = applyAttempts.current[key];
                            const request = prior ?? {
                              expectedRevision: view.revision,
                              expectedResponseVersion: r.version,
                              proposalDigest: r.preview.digest,
                              approvalId: r.approval.id,
                              approvalDigest: r.approval.approvalDigest,
                              operationKey: crypto.randomUUID(),
                            };
                            applyAttempts.current[key] = request;
                            void mutate(`/proposals/${r.id}/apply`, request);
                          }
                        }}
                      >
                        {c(
                          "Приложи одобрената промяна",
                          "Apply approved response",
                        )}
                      </button>
                    </div>
                  </>
                )}
              </section>
            ))}
          </>
        )}
        {tab === "history" && (
          <section className="ps-section">
            <h2 aria-label={c("История на решенията", "Decision history")}>
              {c("История на решенията", "Decision history")}{" "}
              <ContextHelp topic="history" />
            </h2>
            {view.history.length ? (
              <ol className="ps-history">
                {view.history.map((h) => (
                  <li key={h.id}>
                    <strong>
                      {(
                        {
                          entity_post: c("Добавен запис", "Record created"),
                          entity_put: c("Редактиран запис", "Record edited"),
                          entity_delete: c("Изтрит запис", "Record deleted"),
                          unavailability_and_proposal_recorded: c(
                            "Записана неналичност и предложение",
                            "Unavailability and proposal recorded",
                          ),
                          consent: c(
                            "Съгласие, записано от организатора",
                            "Organizer-recorded consent",
                          ),
                          approve: c(
                            "Изрично одобрено предложение",
                            "Exact proposal approved",
                          ),
                          apply: c("Приложена промяна", "Response applied"),
                          task_linked: c(
                            "Свързана организационна задача",
                            "Organizational task linked",
                          ),
                          task_unlinked: c(
                            "Премахната връзка със задача",
                            "Task link removed",
                          ),
                          policy_updated: c(
                            "Променени времеви буфери",
                            "Turnaround buffers changed",
                          ),
                          task_dependencies_updated: c(
                            "Променени зависимости на задачи",
                            "Task dependencies changed",
                          ),
                          seminar_enabled: c(
                            "Активиран семинар",
                            "Seminar enabled",
                          ),
                        } as Record<string, string>
                      )[h.action] ?? c("Записана промяна", "Change recorded")}
                    </strong>
                    <time>
                      {new Intl.DateTimeFormat(
                        language === "bg" ? "bg-BG" : "en-GB",
                        {
                          timeZone: view.event.timezone,
                          dateStyle: "medium",
                          timeStyle: "short",
                        },
                      ).format(new Date(h.created_at))}
                    </time>
                    {typeof h.evidence.label === "string" && (
                      <p>{h.evidence.label}</p>
                    )}
                    {typeof h.evidence.actorLabel === "string" && (
                      <p>
                        {c("Организатор:", "Organizer:")}{" "}
                        {h.evidence.actorLabel}
                      </p>
                    )}
                    {typeof h.evidence.note === "string" && (
                      <p>{h.evidence.note}</p>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p>{c("Все още няма решения.", "No decisions yet.")}</p>
            )}
          </section>
        )}
        {tab === "help" && (
          <section className="ps-section">
            <h2>
              <HelpCircle size={20} />{" "}
              {c("Семинар от нулата", "Create a seminar from scratch")}
            </h2>
            <ol>
              <li>
                {c(
                  "В „Хора и групи“ добавете клуб, група и инструктори. Уточнете подготовката и свободните им часове.",
                  "In People and groups add a club, group and instructors. Specify their teaching scope and availability.",
                )}
              </li>
              <li>
                {c(
                  "В „Ресурси“ въведете площ с капацитет и наличност и необходимото оборудване.",
                  "In Resources add training spaces with capacity and availability, and equipment pools.",
                )}
              </li>
              <li>
                {c(
                  "Изберете „Добави тренировка“. Попълнете име, практика, местни часове, инструктор, групи, площ и бройки оборудване.",
                  "Choose Add session. Enter a name, practice, local times, instructor, groups, training space and equipment quantities.",
                )}
              </li>
              <li>
                {c(
                  "Черновите са позволени. В „Проблеми и решения“ проверете липсващите данни и конфликтите. Свържете изрично организационните задачи.",
                  "Drafts are allowed. In Problems and responses review incomplete data and conflicts. Explicitly link organizational tasks.",
                )}
              </li>
              <li>
                {c(
                  "Запишете неналичността. Прегледайте засегнатите тренировки и предложението. Запишете полученото извън системата съгласие за всяко назначение, одобрете точното предложение и натиснете „Приложи“.",
                  "Record unavailability. Review the affected sessions and proposal. Record externally obtained consent for each assignment, approve the exact proposal, then choose Apply.",
                )}
              </li>
              <li>
                {c(
                  "Записите се пазят в PostgreSQL и могат да се отворят след нов вход. Синтетичният учебен пример е отделен от Вашите данни.",
                  "Records persist in PostgreSQL and can be reopened after signing in. The synthetic learning example is separate from your data.",
                )}
              </li>
            </ol>
            <p>
              {operationsFor(view.event.profile)
                .kinds.map(practice)
                .join(" · ")}
            </p>
          </section>
        )}
        {editor && (
          <EntityEditor
            key={`${editor.kind}:${editor.id}`}
            kind={editor.kind}
            existing={
              editor.id
                ? (p[editor.kind].find((e) => e.id === editor.id) ?? null)
                : null
            }
            view={view}
            busy={busy}
            error={error}
            onClose={() => setEditor(null)}
            onSave={(entity, expectedRevision) =>
              mutate(
                "/entities/" + editor.kind + (editor.id ? "/" + editor.id : ""),
                { expectedRevision, entity },
                editor.id ? "PUT" : "POST",
              )
            }
            onDelete={(expectedRevision) =>
              mutate(
                "/entities/" + editor.kind + "/" + editor.id,
                { expectedRevision },
                "DELETE",
              )
            }
          />
        )}
        {unavailable && (
          <Unavailability
            view={view}
            busy={busy}
            error={error}
            close={() => setUnavailable(false)}
            save={async (body) => {
              const ok = await mutate("/proposals", {
                expectedRevision: view.revision,
                ...body,
              });
              if (ok) {
                setUnavailable(false);
                setTab("problems");
              }
              return ok;
            }}
          />
        )}
      </div>
    </div>
  );
}
function Consent({
  label,
  current,
  busy,
  save,
}: {
  label: string;
  current?: string;
  busy: boolean;
  save: (decision: string, note: string) => Promise<boolean>;
}) {
  const consentId = useId();
  const { language } = useI18n(),
    c = (bg: string, en: string) => (language === "bg" ? bg : en);
  const [note, setNote] = useState(""),
    [decision, setDecision] = useState("accepted");
  return (
    <form
      className="ps-consent"
      onSubmit={(e) => {
        e.preventDefault();
        void save(decision, note);
      }}
    >
      <fieldset disabled={busy}>
        <legend>{label}</legend>
        <p>
          {current === "accepted"
            ? c("Записано е съгласие.", "Consent recorded.")
            : current === "declined"
              ? c("Записан е отказ.", "Decline recorded.")
              : c("Нужно е съгласие.", "Consent is required.")}
        </p>
        <BudoSelect
          id={consentId}
          label={c("Решение", "Decision")}
          help="consent"
          value={decision}
          onChange={setDecision}
          options={[
            { value: "accepted", label: c("Съгласен", "Accepted") },
            { value: "declined", label: c("Отказва", "Declined") },
            { value: "unknown", label: c("Не е уточнено", "Unknown") },
          ]}
        />
        <label>
          {c(
            "Как и кога е получено съгласието (без ненужни лични данни)",
            "How and when consent was obtained (omit unnecessary personal data)",
          )}
          <input
            required
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <button className="button button--secondary" type="submit">
          {c("Запиши уверението", "Record attestation")}
        </button>
      </fieldset>
    </form>
  );
}
function Unavailability({
  view,
  busy,
  error,
  close,
  save,
}: {
  view: SeminarView;
  busy: boolean;
  error: string | null;
  close: () => void;
  save: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const { language } = useI18n(),
    c = (bg: string, en: string) => (language === "bg" ? bg : en);
  const [teacher, setTeacher] = useState(view.program.instructors[0]?.id ?? ""),
    [start, setStart] = useState(view.event.startDate + "T09:00"),
    [end, setEnd] = useState(view.event.startDate + "T10:00");
  return (
    <Sheet
      title={c("Неналичност на инструктор", "Instructor unavailability")}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save({
            instructorId: teacher,
            startLocal: start,
            endLocal: end,
          });
        }}
      >
        <fieldset disabled={busy}>
          <BudoSelect
            id="unavailable-instructor"
            label={c("Инструктор", "Instructor")}
            value={teacher}
            onChange={setTeacher}
            options={view.program.instructors.map((i) => ({
              value: i.id,
              label: i.label,
            }))}
          />
          <div className="ps-editor-grid">
            <EventLocalDateTime
              key={"start-" + language}
              label={c("Начало", "Start")}
              value={start}
              onChange={setStart}
            />
            <EventLocalDateTime
              key={"end-" + language}
              label={c("Край", "End")}
              value={end}
              onChange={setEnd}
            />
          </div>
          <p className="ps-zone-note">
            {c("Местно време на събитието:", "Event local time:")}{" "}
            {view.event.timezone} <ContextHelp topic="timezone" />
          </p>
          {error && <p role="alert">{error}</p>}
          <button className="button button--primary" type="submit">
            {c("Запиши и изчисли предложение", "Record and generate proposal")}
          </button>
        </fieldset>
      </form>
    </Sheet>
  );
}
function Policy({
  view,
  busy,
  save,
}: {
  view: SeminarView;
  busy: boolean;
  save: (policy: Record<string, number>) => Promise<boolean>;
}) {
  const { language } = useI18n(),
    c = (bg: string, en: string) => (language === "bg" ? bg : en);
  const [values, setValues] = useState(view.program.policy);
  const labels: Record<string, string> = {
    setupMinutes: c("Подготовка", "Setup"),
    instructorBreakMinutes: c("Почивка на инструктора", "Instructor break"),
    groupBreakMinutes: c("Почивка на групата", "Group break"),
    zoneTurnaroundMinutes: c("Подготовка на площта", "Space turnaround"),
    equipmentTurnaroundMinutes: c(
      "Подготовка на оборудването",
      "Equipment turnaround",
    ),
  };
  return (
    <section className="ps-section">
      <h2>{c("Времеви буфери в минути", "Turnaround buffers in minutes")}</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(values);
        }}
      >
        <fieldset disabled={busy}>
          <div className="editor-fields">
            {Object.entries(values).map(([key, value]) => (
              <div className="ps-field" key={key}>
                <div className="help-label">
                  <label htmlFor={"buffer-" + key}>{labels[key]}</label>
                  <ContextHelp topic={key as HelpTopic} />
                </div>
                <input
                  id={"buffer-" + key}
                  type="number"
                  min="0"
                  max="1440"
                  step="1"
                  required
                  value={value}
                  onChange={(e) =>
                    setValues((v) => ({ ...v, [key]: Number(e.target.value) }))
                  }
                />
              </div>
            ))}
          </div>
          <button className="button button--secondary" type="submit">
            {c("Запази буферите", "Save buffers")}
          </button>
        </fieldset>
      </form>
    </section>
  );
}
function TaskLinks({
  view,
  busy,
  mutate,
}: {
  view: SeminarView;
  busy: boolean;
  mutate: (
    path: string,
    body: Record<string, unknown>,
    method?: string,
  ) => Promise<boolean>;
}) {
  const { language } = useI18n(),
    c = (bg: string, en: string) => (language === "bg" ? bg : en);
  const [session, setSession] = useState(""),
    [task, setTask] = useState(""),
    [before, setBefore] = useState(""),
    [after, setAfter] = useState("");
  const tasks = view.tasks.map((t) => ({ value: t.id, label: t.title }));
  return (
    <section className="ps-section">
      <h2>
        {c("Изрични връзки със задачи", "Explicit task relationships")}{" "}
        <ContextHelp topic="reviewLinks" />
      </h2>
      <p>
        {c(
          "Създайте организационните задачи от съществуващия раздел „Задачи“, след което ги свържете тук.",
          "Create organizational tasks in the existing Tasks section, then link them here.",
        )}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void mutate("/task-links", {
            expectedRevision: view.revision,
            sessionId: session,
            taskId: task,
          });
        }}
      >
        <fieldset disabled={busy}>
          <BudoSelect
            id="link-session"
            label={c("Тренировка", "Session")}
            value={session}
            onChange={setSession}
            options={[
              { value: "", label: c("Изберете тренировка", "Choose session") },
              ...view.program.sessions.map((s) => ({
                value: s.id,
                label: s.title,
              })),
            ]}
          />
          <BudoSelect
            id="link-task"
            label={c("Задача за преглед", "Task to review")}
            value={task}
            onChange={setTask}
            options={[
              { value: "", label: c("Изберете задача", "Choose task") },
              ...tasks,
            ]}
          />
          <button
            disabled={!session || !task}
            className="button button--secondary"
            type="submit"
          >
            {c("Свържи задачата", "Link task")}
          </button>
        </fieldset>
      </form>
      <ul>
        {view.taskLinks.map((l) => (
          <li key={l.session_id + l.task_id}>
            {view.program.sessions.find((s) => s.id === l.session_id)?.title} →{" "}
            {view.tasks.find((t) => t.id === l.task_id)?.title}
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() =>
                void mutate(
                  "/task-links",
                  {
                    expectedRevision: view.revision,
                    sessionId: l.session_id,
                    taskId: l.task_id,
                  },
                  "DELETE",
                )
              }
            >
              {c("Премахни връзката", "Unlink")}
            </button>
          </li>
        ))}
      </ul>
      <h3>
        {c("Зависимост между задачи", "Task dependency")}{" "}
        <ContextHelp topic="reviewLinks" />
      </h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void mutate(
            "/task-dependencies",
            {
              expectedRevision: view.revision,
              edges: [
                ...view.program.taskEdges,
                { prerequisiteTaskId: before, dependentTaskId: after },
              ],
            },
            "PUT",
          );
        }}
      >
        <fieldset disabled={busy}>
          <BudoSelect
            id="edge-before"
            label={c("Предходна задача", "Prerequisite task")}
            value={before}
            onChange={setBefore}
            options={[{ value: "", label: c("Изберете", "Choose") }, ...tasks]}
          />
          <BudoSelect
            id="edge-after"
            label={c("Зависима задача", "Dependent task")}
            value={after}
            onChange={setAfter}
            options={[{ value: "", label: c("Изберете", "Choose") }, ...tasks]}
          />
          <button
            className="button button--secondary"
            disabled={!before || !after || before === after}
            type="submit"
          >
            {c("Добави зависимост", "Add dependency")}
          </button>
        </fieldset>
      </form>
      <ul>
        {view.program.taskEdges.map((edge, i) => (
          <li key={i}>
            {view.tasks.find((t) => t.id === edge.prerequisiteTaskId)?.title} →{" "}
            {view.tasks.find((t) => t.id === edge.dependentTaskId)?.title}
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() =>
                void mutate(
                  "/task-dependencies",
                  {
                    expectedRevision: view.revision,
                    edges: view.program.taskEdges.filter((_, j) => i !== j),
                  },
                  "PUT",
                )
              }
            >
              {c("Премахни", "Remove")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
