import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PreviewAuthorization,
  type PreviewGrant,
} from "./previewAuthorization.ts";
export function usePreviewGate(userId: string | null, eventId: string | null) {
  const owner = useMemo(
    () => new PreviewAuthorization(userId, eventId),
    [userId, eventId],
  );
  const current = useRef(owner);
  current.current = owner;
  const [record, setRecord] = useState<{
    key: string;
    grant: PreviewGrant | null;
  } | null>(null);
  const check = useCallback(
    () =>
      owner.check(
        () => current.current === owner,
        (grant) => setRecord({ key: owner.key, grant }),
      ),
    [owner],
  );
  useEffect(() => {
    owner.activate();
    void check().catch(() => {});
    const refresh = () => {
      if (document.visibilityState === "visible") void check().catch(() => {});
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, 15000);
    return () => {
      owner.invalidate();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [owner, check]);
  return {
    grant: record?.key === owner.key ? record.grant : null,
    settled: record?.key === owner.key,
    authorize: check,
  };
}
