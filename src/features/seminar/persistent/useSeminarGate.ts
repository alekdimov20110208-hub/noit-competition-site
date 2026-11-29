import { useEffect, useState } from "react";
import { seminarRequest } from "./api.ts";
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
    const controller = new AbortController();
    const check = () => {
      void seminarRequest(eventId, "", undefined, "GET", controller.signal)
        .then((v) => {
          if (!controller.signal.aborted)
            setRecord({ key, enabled: "enabled" in v && v.enabled });
        })
        .catch(() => {
          if (!controller.signal.aborted) setRecord({ key, enabled: false });
        });
    };
    check();
    window.addEventListener("budograph-seminar-enabled", check);
    window.addEventListener("focus", check);
    return () => {
      controller.abort();
      window.removeEventListener("budograph-seminar-enabled", check);
      window.removeEventListener("focus", check);
    };
  }, [userId, eventId, organizer, key]);
  return (
    !!userId && !!eventId && organizer && record?.key === key && record.enabled
  );
}
