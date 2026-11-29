import { getCalendarDayNumber } from "../domain/taskTiming.ts";
export function localDateText(iso: string, language: "bg" | "en"): string {
  const [year, month, day] = iso.split("-");
  return [day, month, year].join(language === "bg" ? "." : "/");
}
export function parseLocalDateText(
  text: string,
  language: "bg" | "en",
): string | null {
  const match = text.match(
    language === "bg"
      ? /^(\d{2})\.(\d{2})\.(\d{4})$/
      : /^(\d{2})\/(\d{2})\/(\d{4})$/,
  );
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  return !iso.startsWith("0000-") && getCalendarDayNumber(iso) !== null
    ? iso
    : null;
}
export function validLocalTime(text: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text);
}
