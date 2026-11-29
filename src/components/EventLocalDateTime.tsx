import { useId, useState } from "react";
import { useI18n } from "../i18n/index.ts";
import {
  localDateText,
  parseLocalDateText,
  validLocalTime,
} from "./eventLocalInput.ts";

/** Edits a wall-clock string, never a browser-zone Date. The server remains the
 * authority for the event zone, event bounds and DST ambiguity validation. */
export function EventLocalDateTime({
  label,
  value,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId?: string;
}) {
  const { language } = useI18n();
  const c = (bg: string, en: string) => (language === "bg" ? bg : en);
  const id = useId();
  const [date, setDate] = useState(() =>
    localDateText(value.slice(0, 10), language),
  );
  const [time, setTime] = useState(value.slice(11, 16));
  return (
    <fieldset className="event-local-input" data-testid={testId}>
      <legend>{label}</legend>
      <div className="event-local-input__parts">
        <label htmlFor={id + "-date"}>
          <span>{c("Дата", "Date")}</span>
          <input
            id={id + "-date"}
            type="text"
            inputMode="numeric"
            required
            autoComplete="off"
            placeholder={c("ДД.ММ.ГГГГ", "DD/MM/YYYY")}
            value={date}
            aria-describedby={id + "-format"}
            onChange={(event) => {
              const next = event.target.value;
              setDate(next);
              const iso = parseLocalDateText(next, language);
              event.target.setCustomValidity(
                iso
                  ? ""
                  : c(
                      "Въведете валидна дата ДД.ММ.ГГГГ.",
                      "Enter a valid date DD/MM/YYYY.",
                    ),
              );
              if (iso && validLocalTime(time)) onChange(`${iso}T${time}`);
            }}
          />
        </label>
        <label htmlFor={id + "-time"}>
          <span>{c("Час", "Time")}</span>
          <input
            id={id + "-time"}
            type="text"
            inputMode="text"
            required
            autoComplete="off"
            placeholder="HH:mm"
            pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
            value={time}
            aria-describedby={id + "-format"}
            onChange={(event) => {
              const next = event.target.value;
              setTime(next);
              const iso = parseLocalDateText(date, language);
              if (iso && validLocalTime(next)) onChange(`${iso}T${next}`);
            }}
          />
        </label>
      </div>
      <small id={id + "-format"}>
        {c("ДД.ММ.ГГГГ · 24-часов формат", "DD/MM/YYYY · 24-hour time")}
      </small>
    </fieldset>
  );
}
