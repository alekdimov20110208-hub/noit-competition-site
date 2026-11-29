import { getCalendarDayNumber } from "../../domain/taskTiming.ts";
import { useI18n } from "../../i18n/index.ts";

/** A calendar-date label only; never converts an event day to the user's timezone. */
export function EventDateStamp({ date }: { date: string }) {
  const { locale, formatDate } = useI18n();
  if (getCalendarDayNumber(date) === null) return null;
  const parts = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).formatToParts(new Date(`${date}T12:00:00Z`));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;

  return (
    <time
      className="event-date-stamp"
      dateTime={date}
      aria-label={formatDate(date)}
    >
      <span className="event-date-stamp__month" aria-hidden="true">
        {part("month")}
      </span>
      <span className="event-date-stamp__day" aria-hidden="true">
        {part("day")}
      </span>
      <span className="event-date-stamp__year" aria-hidden="true">
        {part("year")}
      </span>
    </time>
  );
}
