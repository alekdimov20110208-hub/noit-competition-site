import { useEffect, useState } from "react";
import { seminarRequest } from "./api.ts";
import { auth } from "../../../auth/runtime.ts";
export function useSeminarGate(
  userId: string | null,
  eventId: string | null,
  organizer: boolean,
) {
  const key = `${userId}:${eventId}:${organizer}`;
  const [record, setRecord] = useState<{
    key: string;
    enabled: boolean;
  } | null>(null);
  useEffect(() => {
    if (!userId || !eventId || !organizer) return;
    let active = true;
    let pending: AbortController | null = null;
    const check = (invalidate = false) => {
      if (!active || !auth.isVerified() || (pending && !invalidate)) return;
      // Activation invalidates a read of the previous disabled configuration.
      // Ticket ownership also protects against transports that ignore abort.
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void seminarRequest(eventId, "", undefined, "GET", AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(10000),
      ]))
        .then((v) => {
          if (active && pending === controller && !controller.signal.aborted && auth.isVerified())
            setRecord({ key, enabled: "enabled" in v && v.enabled });
        })
        .catch(() => { /* Preserve the known gate; backend authorization remains authoritative. */ })
        .finally(() => { if (pending === controller) pending = null; });
    };
    check();
    const onEnabled = () => check(true);
    const unsubscribe = auth.subscribe(() => { if (auth.isVerified()) check(); });
    const onFocus = () => { void auth.revalidate().then(() => check()); };
    window.addEventListener("budograph-seminar-enabled", onEnabled);
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      pending?.abort();
      unsubscribe();
      window.removeEventListener("budograph-seminar-enabled", onEnabled);
      window.removeEventListener("focus", onFocus);
    };
  }, [userId, eventId, organizer, key]);
  return (
    !!userId && !!eventId && organizer && record?.key === key && record.enabled
  );
}
