// SPDX-License-Identifier: GPL-3.0-only
import { useState } from "react";
import {
  fields,
  fieldIds,
  levels,
  modes,
  states,
  visibleFields,
  type Answers,
  type SportPolicy,
  type FieldState,
} from "../../../server/src/events/registration-fields.ts";
import { practices } from "../../../server/src/events/training-catalog.ts";
import type { DisciplineKey } from "../../../server/src/events/domain-profiles.ts";
import { BudoSelect } from "../../components/BudoSelect.tsx";
import { useI18n } from "../../i18n/index.ts";

export function SportSettings({
  discipline,
  modeGroups,
  value,
  change,
}: {
  discipline: DisciplineKey;
  modeGroups: boolean;
  value: SportPolicy;
  change: (next: SportPolicy) => void;
}) {
  const { language } = useI18n(),
    i = language === "bg" ? 0 : 1;
  return (
    <div className="portal-form-grid sport-settings">
      {visibleFields(discipline, modeGroups).map((id) => (
        <BudoSelect
          key={id}
          id={"configure-" + id}
          label={fields[id].label[i]}
          value={value[id]}
          options={(Object.keys(states) as FieldState[]).map((k) => ({
            value: k,
            label: states[k][i],
          }))}
          onChange={(v) => change({ ...value, [id]: v })}
        />
      ))}
    </div>
  );
}

export function SportFields({
  policy,
  answers,
  change,
  invalid = false,
}: {
  policy: SportPolicy;
  answers: Answers;
  change: (a: Answers) => void;
  invalid?: boolean;
}) {
  const { language } = useI18n(),
    bg = language === "bg",
    i = bg ? 0 : 1;
  const selected = answers.interests ?? [];
  function set<K extends keyof Answers>(key: K, value: Answers[K]) {
    const next = { ...answers };
    if (value === undefined) delete next[key];
    else next[key] = value;
    change(next);
  }
  if (fieldIds.every((id) => policy[id] === "off")) return null;
  return (
    <section
      className="portal-form-section sport-fields"
      id="portal-sport"
      tabIndex={-1}
      aria-label={bg ? "Тренировки" : "Training"}
      aria-describedby={invalid ? "portal-error-sport" : undefined}
    >
      <p>
        {bg
          ? "Организаторът потвърждава групата и занятията. Интересът не гарантира участие или допускане до контактна тренировка."
          : "The organizer confirms groups and sessions. Interest does not guarantee a place or approval for contact training."}
      </p>
      {policy.mode !== "off" && (
        <p className="portal-secondary">
          {bg
            ? "Изберете един режим или приемете който и да е от двата. Назначава се само една група за целия блок."
            : "Choose one mode or accept either. You can join only one group for the entire block."}
        </p>
      )}
      {fieldIds.map((id) => {
        if (policy[id] === "off") return null;
        const label = fields[id].label[i] + " · " + states[policy[id]][i];
        const missing = invalid && policy[id] === "required" && !answers[id];
        if (id === "interests")
          return (
            <fieldset key={id} aria-invalid={missing} className="sport-options">
              <legend>{label}</legend>
              {policy.options.map((k) => (
                <label key={k} className="portal-check">
                  <input
                    type="checkbox"
                    className="budo-checkbox"
                    id={"interest-" + k}
                    checked={selected.includes(k)}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...selected, k]
                        : selected.filter((v) => v !== k);
                      set("interests", next.length ? next : undefined);
                    }}
                  />
                  <span>{practices[k][i]}</span>
                </label>
              ))}
            </fieldset>
          );
        if (id === "rank")
          return (
            <label key={id} className="portal-field">
              {label}
              <input
                id="sport-rank"
                autoComplete="off"
                maxLength={fields.rank.max}
                value={answers.rank ?? ""}
                required={policy.rank === "required"}
                aria-invalid={missing}
                onChange={(e) => set("rank", e.target.value || undefined)}
              />
            </label>
          );
        const choices = id === "mode" ? modes : levels;
        return (
          <BudoSelect
            key={id}
            id={"sport-" + id}
            label={label}
            value={answers[id] ?? ""}
            invalid={missing}
            options={[
              { value: "", label: bg ? "Без избор" : "No selection" },
              ...Object.entries(choices).map(([value, pair]) => ({
                value,
                label: pair[i],
              })),
            ]}
            onChange={(v) => {
              if (id === "mode")
                set(
                  "mode",
                  (Object.keys(modes) as (keyof typeof modes)[]).find(
                    (k) => k === v,
                  ),
                );
              else
                set(
                  "experience",
                  (Object.keys(levels) as (keyof typeof levels)[]).find(
                    (k) => k === v,
                  ),
                );
            }}
          />
        );
      })}
    </section>
  );
}
export function SportPreview({ policy }: { policy: SportPolicy }) {
  const [values, set] = useState<Answers>({});
  return <SportFields policy={policy} answers={values} change={set} />;
}
export function AnswerReview({ answers }: { answers: Answers }) {
  const { language } = useI18n(),
    i = language === "bg" ? 0 : 1;
  const values = {
    experience: answers.experience && levels[answers.experience]?.[i],
    rank: answers.rank,
    mode: answers.mode && modes[answers.mode]?.[i],
    interests: answers.interests?.map((k) => practices[k]?.[i]).join(", "),
  };
  return (
    <dl className="management-facts management-private sport-review">
      {fieldIds.map((id) =>
        values[id] ? (
          <div key={id}>
            <dt>
              {fields[id].label[i]} ·{" "}
              {fields[id].role === "preference"
                ? i
                  ? "Preference"
                  : "Предпочитание"
                : i
                  ? "Self-reported"
                  : "Декларирано"}
            </dt>
            <dd>{values[id]}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}
