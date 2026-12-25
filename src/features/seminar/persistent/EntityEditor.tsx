import {
  operationsFor,
  practices as labels,
  resources,
  spaces,
  trainingMode,
  presets,
  type PracticeType,
  type Booking,
  type Demand,
} from "../../../../server/src/events/training-catalog.ts";
import { ContextHelp } from "../../../components/ContextHelp.tsx";
import type { HelpTopic } from "../../../components/helpContent.ts";
import { EventLocalDateTime } from "../../../components/EventLocalDateTime.tsx";
import { useState, type ReactNode } from "react";
import { BudoSelect } from "../../../components/BudoSelect.tsx";
import { supportsSelectTopLayer } from "../../../components/budoSelectOverlay.ts";
import { Sheet } from "../features/Primitives.tsx";
import { useI18n } from "../../../i18n/index.ts";
import type { Availability, Collection, SeminarView } from "./types.ts";
type Entity = SeminarView["program"][Collection][number];
export function EntityEditor({
  kind,
  existing,
  view,
  busy,
  error,
  onClose,
  onSave,
  onDelete,
}: {
  kind: Collection;
  existing: Entity | null;
  view: SeminarView;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (
    entity: Record<string, unknown>,
    expectedRevision: number,
  ) => Promise<boolean>;
  onDelete: (expectedRevision: number) => Promise<boolean>;
}) {
  const { language } = useI18n(),
    c = (bg: string, en: string) => (language === "bg" ? bg : en);
  const ops = operationsFor(view.event.profile),
    extended = !!view.event.profile;
  const local = (pair: readonly [string, string]) =>
    pair[language === "bg" ? 0 : 1];
  const start = view.event.startDate,
    end = view.event.endDate,
    p = view.program;
  const [fields, setFields] = useState<Record<string, unknown>>(() =>
    existing
      ? Object.fromEntries(Object.entries(existing).filter(([k]) => k !== "id"))
      : kind === "sessions"
        ? {
            title: "",
            practiceType: ops.kinds[0],
            startLocal: start + "T09:00",
            endLocal: start + "T10:00",
            instructorId: null,
            groupIds: [],
            zoneId: null,
            equipment: [],
            assignmentConfirmed: false,
          }
        : kind === "instructors"
          ? {
              label: "",
              practiceTypes: [],
              groupIds: [],
              capabilityConfirmed: false,
              availability: [],
            }
          : kind === "clubs"
            ? { label: "", confirmation: "pending" }
            : kind === "groups"
              ? {
                  label: "",
                  expectedHeadcount: 0,
                  clubId: null,
                  compositionConfirmed: false,
                }
              : kind === "zones"
                ? { label: "", configuredCapacity: 0, availability: [] }
                : {
                    label: "",
                    equipmentType: ops.resources[0],
                    totalUnits: 0,
                    unavailableUnits: 0,
                  },
  );
  const [baseRevision] = useState(view.revision);
  const [deleting, setDeleting] = useState(false);
  const set = (key: string, value: unknown) =>
    setFields((f) => ({
      ...f,
      [key]: value,
      ...(extended &&
      kind === "instructors" &&
      ["practiceTypes", "groupIds"].includes(key)
        ? { capabilityConfirmed: false }
        : {}),
      ...(extended && kind === "sessions" && key === "instructorId"
        ? { assignmentConfirmed: false }
        : {}),
      ...(extended &&
      kind === "sessions" &&
      ops.supervised.includes(f.practiceType as PracticeType) &&
      ["supervision", "instructorId", "groupIds"].includes(key)
        ? { policyConfirmed: false }
        : {}),
    }));
  const input = (
    key: string,
    label: string,
    type = "text",
    optional = false,
  ) =>
    type === "datetime-local" ? (
      <EventLocalDateTime
        key={key + language}
        label={label}
        testId={"ps-" + key}
        value={String(fields[key] ?? "")}
        onChange={(value) => set(key, value)}
      />
    ) : (
      <div className="ps-field" key={key}>
        <div className="help-label">
          <label htmlFor={"ps-" + key}>{label}</label>
          {key === "configuredCapacity" && <ContextHelp topic="capacity" />}
        </div>
        <input
          id={"ps-" + key}
          data-testid={"ps-" + key}
          type={type}
          required={!optional}
          value={String(fields[key] ?? "")}
          min={type === "number" ? 0 : undefined}
          maxLength={type === "text" ? 200 : undefined}
          step={type === "number" ? 1 : undefined}
          onChange={(e) =>
            set(
              key,
              type === "number" ? Number(e.target.value) : e.target.value,
            )
          }
        />
      </div>
    );
  const topics: Record<string, HelpTopic> = {
    confirmation: "clubs",
    clubId: "groups",
    configuredCapacity: "capacity",
    totalUnits: "equipment",
    unavailableUnits: "equipment",
    equipmentType: "equipment",
    practiceTypes: "capability",
    groupIds: kind === "instructors" ? "capability" : "groups",
    capabilityConfirmed: "capability",
    compositionConfirmed: "groups",
    assignmentConfirmed: "assignment",
    instructorId: "assignment",
    zoneId: "capacity",
  };
  const select = (
    key: string,
    label: string,
    options: { value: string; label: string }[],
    nullable = false,
  ) => (
    <BudoSelect
      id={"ps-" + key}
      testId={"ps-" + key}
      label={label}
      help={topics[key]}
      value={String(fields[key] ?? "")}
      onChange={(v) =>
        key === "practiceType"
          ? changePractice(v)
          : set(key, nullable && !v ? null : v)
      }
      options={
        nullable
          ? [
              { value: "", label: c("Не е уточнено", "Not specified") },
              ...options,
            ]
          : options
      }
      popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
      disabled={busy}
    />
  );
  const check = (key: string, label: string) => (
    <div className="ps-confirmation ps-full">
      <label className="ps-check">
        <input
          type="checkbox"
          className="budo-checkbox"
          checked={fields[key] === true}
          onChange={(e) => set(key, e.target.checked)}
        />
        <span>{label}</span>
      </label>
      {topics[key] && <ContextHelp topic={topics[key]} />}
    </div>
  );
  const multiple = (
    key: string,
    label: string,
    items: { id: string; label: string }[],
  ) => (
    <fieldset className="ps-options ps-full">
      <legend>
        {label} {topics[key] && <ContextHelp topic={topics[key]} />}
      </legend>
      {items.length ? (
        items.map((i) => (
          <label className="ps-check" key={i.id}>
            <input
              type="checkbox"
              className="budo-checkbox"
              checked={(fields[key] as string[]).includes(i.id)}
              onChange={(e) =>
                set(
                  key,
                  e.target.checked
                    ? [...(fields[key] as string[]), i.id]
                    : (fields[key] as string[]).filter((x) => x !== i.id),
                )
              }
            />
            <span>{i.label}</span>
          </label>
        ))
      ) : (
        <p>
          {c(
            "Първо добавете необходимите записи.",
            "Add the required records first.",
          )}
        </p>
      )}
    </fieldset>
  );
  const practices = ops.kinds.map((id) => ({ id, label: local(labels[id]) }));
  const activity = fields.practiceType as PracticeType;
  const fixed = trainingMode(activity);
  const optional = (key: string, label: string) =>
    input(key, label, "text", true);
  const eligibility = ops.attributes.map((key) => {
    const names = {
      experience: c("Опит", "Experience"),
      rank: c("Степен по местната система", "Local rank"),
      weightBand: c("Теглова група", "Weight band"),
      mode: c("Режим", "Mode"),
    };
    return key !== "mode" ? (
      optional(key, names[key])
    ) : fixed ? (
      <p key={key}>
        {names.mode} · {fixed === "gi" ? "Gi" : "No-Gi"}
      </p>
    ) : (
      <div key={key}>
        {select(
          key,
          names.mode,
          [
            { value: "gi", label: "Gi" },
            { value: "no-gi", label: "No-Gi" },
          ],
          true,
        )}
      </div>
    );
  });
  const spaceOptions = ops.spaces.map((value) => ({
    value,
    label: local(spaces[value]),
  }));
  const templates = presets(ops);
  const template = templates.find((t) => t.kind === activity);
  const changePractice = (value: string, preset = false) => {
    const source = templates.find((t) => t.kind === value);
    if (!source) return;
    const updated = {
      ...fields,
      practiceType: value,
      assignmentConfirmed: false,
    } as Record<string, unknown>;
    for (const key of ["supervision", "policyConfirmed", "mode"])
      delete updated[key];
    if (preset) {
      updated.title = local(labels[source.kind]);
      updated.requiredSpace = source.space;
    }
    setFields(updated);
  };
  const reservations = (pool: { id: string; label: string }) => {
    const items = fields.equipment as Booking[];
    const item = items.find((i) => i.poolId === pool.id) ?? {
      poolId: pool.id,
      quantity: 0,
    };
    const update = (quantity: number, demand?: Demand) =>
      set("equipment", [
        ...items.filter((e) => e.poolId !== pool.id),
        ...(quantity || demand
          ? [{ poolId: pool.id, quantity, ...(demand ? { demand } : {}) }]
          : []),
      ]);
    const d = item.demand;
    const qty = (
      label: string,
      value: number,
      onChange: (n: number) => void,
      min = 1,
    ) => (
      <label>
        {label}
        <input
          required
          type="number"
          step={1}
          min={min}
          max={100000}
          value={value || (min === 0 ? 0 : "")}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </label>
    );
    return (
      <div key={pool.id} className="ps-booking">
        <strong>{pool.label}</strong>
        {qty(
          c("Резервирани", "Reserved"),
          item.quantity,
          (n) => update(n, d),
          0,
        )}
        {extended && (
          <BudoSelect
            id={"basis-" + pool.id}
            label={c("Изчисляване на нуждата", "Demand rule")}
            disabled={busy}
            value={d?.basis ?? ""}
            onChange={(v) =>
              update(
                item.quantity,
                v
                  ? {
                      basis: v as Demand["basis"],
                      units: d?.units ?? 0,
                      ...(v === "perN" ? { per: 0 } : {}),
                    }
                  : undefined,
              )
            }
            popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
            options={[
              {
                value: "",
                label: c("Без допълнително правило", "No extra rule"),
              },
              {
                value: "fixed",
                label: c("За тренировката", "Fixed per session"),
              },
              {
                value: "participant",
                label: c("На участник", "Per participant"),
              },
              { value: "group", label: c("На група", "Per group") },
              {
                value: "perN",
                label: c("На всеки N участници", "Per N participants"),
              },
            ]}
          />
        )}
        {d &&
          qty(c("Нужни бройки", "Units required"), d.units, (units) =>
            update(item.quantity, { ...d, units }),
          )}
        {d?.basis === "perN" &&
          qty(
            c("N души (закръгляне нагоре)", "N people (round up)"),
            d.per ?? 0,
            (per) => update(item.quantity, { ...d, per }),
          )}
      </div>
    );
  };
  let controls: ReactNode;
  if (kind === "sessions")
    controls = (
      <>
        {extended && !existing && (
          <div className="ps-full">
            <BudoSelect
              id="ps-template"
              label={c("Започни от шаблон", "Start from a preset")}
              disabled={busy}
              value=""
              popupLayer={supportsSelectTopLayer() ? "top-layer" : "inline"}
              options={[
                {
                  value: "",
                  label: c("Изберете по желание", "Optional preset"),
                },
                ...templates.map(({ kind }) => ({
                  value: kind,
                  label: local(labels[kind]),
                })),
              ]}
              onChange={(v) => changePractice(v, true)}
            />
            <small>
              {c(
                "Попълва име, практика и предложение за площ. Потвърдете хората и бройките отделно.",
                "Fills name, practice and suggested space. Confirm people and quantities separately.",
              )}
            </small>
          </div>
        )}
        {input("title", c("Име на тренировката", "Session name"))}
        {select(
          "practiceType",
          c("Практика", "Practice"),
          practices.map((i) => ({ value: i.id, label: i.label })),
        )}
        {input("startLocal", c("Начало", "Start"), "datetime-local")}
        {input("endLocal", c("Край", "End"), "datetime-local")}
        {select(
          "instructorId",
          c("Инструктор", "Instructor"),
          p.instructors.map((i) => ({ value: i.id, label: i.label })),
          true,
        )}
        {multiple(
          "groupIds",
          c("Участващи групи", "Participant groups"),
          p.groups,
        )}
        {select(
          "zoneId",
          c("Тренировъчна площ", "Training space"),
          p.zones.map((i) => ({ value: i.id, label: i.label })),
          true,
        )}
        {extended && (
          <>
            {select(
              "requiredSpace",
              c("Изискван вид площ", "Required space type"),
              spaceOptions,
              true,
            )}
            {optional(
              "personalEquipment",
              c("Лична екипировка за проверка", "Personal kit to check"),
            )}
            {ops.contact &&
              optional("contact", c("Характер на контакта", "Contact mode"))}
            {ops.supervised.includes(activity) && (
              <>
                {optional(
                  "supervision",
                  c("Изискване за надзор", "Supervision requirement"),
                )}
                {check(
                  "policyConfirmed",
                  c(
                    "Потвърждавам правилата за надзор. Нужен е инструктор с тази конкретна компетентност.",
                    "I confirm the supervision policy. The instructor must cover this exact activity.",
                  ),
                )}
              </>
            )}
            <p className="ps-full secondary-copy">
              {c(
                "Условия за всяка група. Попълнете само задължителните за тази тренировка етикети. Сравняват се точно.",
                "Group requirements. Enter only the labels required for this session. Every group must match exactly.",
              )}
            </p>
            {eligibility}
          </>
        )}
        {check(
          "assignmentConfirmed",
          c(
            "Организаторът потвърждава първоначалното назначение",
            "Organizer confirms the initial assignment",
          ),
        )}
        <fieldset className="ps-options ps-full">
          <legend>
            {c("Оборудване: резервирани бройки", "Equipment: reserved units")}{" "}
            <ContextHelp topic="reservations" />
          </legend>
          {!p.equipmentPools.length && (
            <p className="secondary-copy">
              {c(
                "Все още няма оборудване. Добавете го от „Ресурси“.",
                "No equipment yet. Add it in Resources.",
              )}
            </p>
          )}
          {extended && template?.equipment && (
            <p>
              {c("Проверете нуждата от", "Consider")} ·{" "}
              {local(resources[template.equipment])}
            </p>
          )}
          {extended && (activity === "jo" || activity === "bokken") && (
            <p>
              {c(
                "За всеки потвърден участник резервирайте поне един съответен учебен предмет.",
                "Reserve at least one matching training weapon per confirmed participant.",
              )}
            </p>
          )}
          <div className="ps-equipment-grid">
            {p.equipmentPools.map(reservations)}
          </div>
        </fieldset>
      </>
    );
  else if (kind === "instructors")
    controls = (
      <>
        {input("label", c("Име на инструктора", "Instructor name"))}
        {multiple(
          "practiceTypes",
          c("Практики, които може да води", "Declared teaching practices"),
          practices,
        )}
        {multiple(
          "groupIds",
          c("Групи в заявената подготовка", "Groups covered by teaching scope"),
          p.groups,
        )}
        {check(
          "capabilityConfirmed",
          c(
            "Организаторът е проверил заявената подготовка",
            "Organizer has verified the declared teaching scope",
          ),
        )}
      </>
    );
  else if (kind === "clubs")
    controls = (
      <>
        {input("label", c("Име на клуба", "Club name"))}
        {select("confirmation", c("Участие", "Participation"), [
          { value: "pending", label: c("Не е потвърдено", "Pending") },
          {
            value: "confirmed",
            label: c("Потвърдено от организатора", "Organizer confirmed"),
          },
          { value: "declined", label: c("Отказано", "Declined") },
        ])}
      </>
    );
  else if (kind === "groups")
    controls = (
      <>
        {input("label", c("Име на групата", "Group name"))}
        {eligibility}
        {input(
          "expectedHeadcount",
          c("Очакван брой участници", "Expected participants"),
          "number",
        )}
        {select(
          "clubId",
          c("Клуб", "Club"),
          p.clubs.map((i) => ({ value: i.id, label: i.label })),
          true,
        )}
        {check(
          "compositionConfirmed",
          c(
            "Броят и съставът са потвърдени; групите не се припокриват",
            "Count and composition confirmed; groups are disjoint",
          ),
        )}
      </>
    );
  else if (kind === "zones")
    controls = (
      <>
        {input("label", c("Име на тренировъчната площ", "Training space name"))}
        {extended && (
          <>
            {select("space", c("Вид площ", "Space type"), spaceOptions, true)}
            {select(
              "sharedWith",
              c("Дели същата площ с", "Shares exclusive space with"),
              p.zones
                .filter((z) => !z.sharedWith && z.id !== existing?.id)
                .map((z) => ({ value: z.id, label: z.label })),
              true,
            )}
          </>
        )}
        {input(
          "configuredCapacity",
          c("Капацитет (участници)", "Capacity (participants)"),
          "number",
        )}
      </>
    );
  else
    controls = (
      <>
        {input("label", c("Име на оборудването", "Equipment pool name"))}
        {select(
          "equipmentType",
          c("Вид", "Type"),
          ops.resources.map((value) => ({
            value,
            label: local(resources[value]),
          })),
        )}
        {extended &&
          check(
            "supplyUnknown",
            c("Наличността предстои да се провери", "Stock is unconfirmed"),
          )}
        {input("totalUnits", c("Общ брой", "Total units"), "number")}
        {input(
          "unavailableUnits",
          c("Неналични бройки", "Unavailable units"),
          "number",
        )}
      </>
    );
  const availability = fields.availability as Availability[] | undefined;
  return (
    <Sheet
      title={
        (existing ? c("Редактиране на ", "Edit ") : c("Добавяне на ", "Add ")) +
        {
          instructors: c("инструктор", "instructor"),
          clubs: c("клуб", "club"),
          groups: c("група", "group"),
          zones: c("тренировъчна площ", "training space"),
          equipmentPools: c("оборудване", "equipment"),
          sessions: c("тренировка", "training session"),
        }[kind]
      }
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="ps-editor"
        onSubmit={(e) => {
          e.preventDefault();
          const payload = { ...fields };
          for (const k of [
            "experience",
            "rank",
            "mode",
            "weightBand",
            "personalEquipment",
            "contact",
            "supervision",
            "requiredSpace",
            "space",
            "sharedWith",
          ])
            if (!String(payload[k] ?? "").trim()) delete payload[k];
          if (payload.supplyUnknown === false) delete payload.supplyUnknown;
          void onSave(payload, baseRevision).then((ok) => {
            if (ok) onClose();
          });
        }}
      >
        <fieldset disabled={busy}>
          <div className="editor-fields ps-editor-grid">{controls}</div>
          {availability && (
            <fieldset className="ps-options ps-full">
              <legend>
                {c("Наличност", "Availability")}{" "}
                <ContextHelp topic="availability" />
              </legend>
              <p>
                {c(
                  "Празният списък означава неизвестна наличност.",
                  "An empty list means availability is unknown.",
                )}
              </p>
              {availability.map((a, i) => (
                <div className="ps-availability" key={i}>
                  <EventLocalDateTime
                    key={"from-" + language}
                    label={c("От", "From")}
                    value={a.startLocal}
                    onChange={(value) =>
                      set(
                        "availability",
                        availability.map((v, j) =>
                          i === j ? { ...v, startLocal: value } : v,
                        ),
                      )
                    }
                  />
                  <EventLocalDateTime
                    key={"until-" + language}
                    label={c("До", "Until")}
                    value={a.endLocal}
                    onChange={(value) =>
                      set(
                        "availability",
                        availability.map((v, j) =>
                          i === j ? { ...v, endLocal: value } : v,
                        ),
                      )
                    }
                  />
                  {(kind === "instructors" || extended) && (
                    <BudoSelect
                      id={"availability-state-" + i}
                      label={c("Състояние", "State")}
                      value={a.state}
                      onChange={(state) =>
                        set(
                          "availability",
                          availability.map((v, j) =>
                            i === j ? { ...v, state } : v,
                          ),
                        )
                      }
                      options={["available", "unavailable", "unknown"].map(
                        (value) => ({
                          value,
                          label:
                            value === "available"
                              ? c("Наличен", "Available")
                              : value === "unavailable"
                                ? c("Неналичен", "Unavailable")
                                : c("Не е уточнено", "Unknown"),
                        }),
                      )}
                    />
                  )}
                  <button
                    type="button"
                    className="button button--quiet"
                    onClick={() =>
                      set(
                        "availability",
                        availability.filter((_, j) => i !== j),
                      )
                    }
                  >
                    {c("Премахни интервала", "Remove interval")}
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="button button--secondary"
                onClick={() =>
                  set("availability", [
                    ...availability,
                    {
                      startLocal: start + "T07:00",
                      endLocal: end + "T21:00",
                      state: "available",
                    },
                  ])
                }
              >
                {c("Добави интервал", "Add availability")}
              </button>
            </fieldset>
          )}
          {(availability || kind === "sessions") && (
            <p className="secondary-copy ps-zone-note">
              {c("Местно време на събитието:", "Event local time:")}{" "}
              {view.event.timezone}
              <ContextHelp topic="timezone" />
            </p>
          )}
          {kind === "sessions" && (
            <p className="secondary-copy ps-draft-note">
              {c(
                "Без инструктор, група или площ тренировката остава чернова.",
                "Without an instructor, group or space, the session remains a draft.",
              )}
              <ContextHelp topic="draft" />
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="seminar-feedback seminar-feedback--error"
            >
              {error}
            </p>
          )}
          <div className="sheet-actions">
            <button className="button button--primary" type="submit">
              {busy ? c("Запазване…", "Saving…") : c("Запази", "Save")}
            </button>
            <button
              className="button button--secondary"
              type="button"
              onClick={onClose}
            >
              {c("Отказ", "Cancel")}
            </button>
            {existing && (
              <button
                type="button"
                className="button button--quiet"
                onClick={() => setDeleting(true)}
              >
                {c("Изтрий", "Delete")}
              </button>
            )}
          </div>
          {deleting && (
            <div role="alert">
              <p>
                {c(
                  "Да се изтрие ли този запис? Свързаните записи и историята са защитени.",
                  "Delete this record? Related records and history are protected.",
                )}
              </p>
              <button
                className="button button--secondary"
                type="button"
                onClick={() =>
                  void onDelete(baseRevision).then((ok) => {
                    if (ok) onClose();
                  })
                }
              >
                {c("Потвърди изтриването", "Confirm deletion")}
              </button>
              <button
                type="button"
                className="button button--quiet"
                onClick={() => setDeleting(false)}
              >
                {c("Отказ", "Cancel")}
              </button>
            </div>
          )}
        </fieldset>
      </form>
    </Sheet>
  );
}
