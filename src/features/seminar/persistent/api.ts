import type { SeminarView } from "./types.ts";
export class SeminarFailure extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}
export async function seminarRequest(
  eventId: string,
  path = "",
  body?: unknown,
  method = "POST",
  signal?: AbortSignal,
): Promise<
  | SeminarView
  | { enabled: false }
  | { view: SeminarView; receipt?: unknown; replayed?: boolean }
> {
  const res = await fetch(
    `/api/events/${encodeURIComponent(eventId)}/seminar${path}`,
    {
      method: body === undefined ? "GET" : method,
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
    },
  );
  const data = await res.json();
  if (!res.ok)
    throw new SeminarFailure(
      typeof data.code === "string" ? data.code : "UNAVAILABLE",
      res.status,
    );
  return data;
}
