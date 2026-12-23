// SPDX-License-Identifier: GPL-3.0-only
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/index.ts";
import { portalApi } from "../../services/participantPortal.ts";
import "./portal.css";

type Kind = "window" | "new" | "return";

export function PilotAccess({
  eventId,
  kind,
  version,
  requestId,
}: {
  eventId: string;
  kind: Kind;
  version?: number;
  requestId?: string;
}) {
  const { t, language } = useI18n();
  const controller = kind === "window";
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<{ value: string; until: number } | null>(
    null,
  );
  const current = useRef(0);
  const clear = useCallback(() => {
    current.current++;
    setBusy(false);
    setResult(null);
    setChecked(false);
    setFailed(false);
  }, []);
  useEffect(() => {
    const marker = current;
    const hide = () => {
      if (document.visibilityState === "hidden") clear();
    };
    window.addEventListener("pagehide", clear);
    window.addEventListener("offline", clear);
    document.addEventListener("visibilitychange", hide);
    return () => {
      marker.current++;
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("offline", clear);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [clear]);
  useEffect(() => {
    if (!result) return;
    const timeout = window.setTimeout(
      clear,
      Math.min(120000, Math.max(0, result.until - Date.now())),
    );
    return () => window.clearTimeout(timeout);
  }, [result, clear]);
  async function issue() {
    if (!checked || busy || result) return;
    const generation = ++current.current;
    setBusy(true);
    setFailed(false);
    try {
      const api = portalApi(eventId);
      const expected =
        version ??
        (controller ? null : (await api.admin()).state?.config.version);
      if (current.current !== generation) return;
      if ((!controller && !expected) || (kind === "return" && !requestId))
        throw Error();
      const value = controller
        ? await api.controller()
        : await api.invite(expected!, requestId ?? null);
      const until = Date.parse(value.expiresAt);
      const secret =
        "authorization" in value ? value.authorization : value.pass;
      if (!(until > Date.now()) || !/^[a-zA-Z0-9.]{80,180}$/.test(secret))
        throw Error();
      if (current.current === generation) setResult({ value: secret, until });
    } catch {
      if (current.current === generation) setFailed(true);
    } finally {
      if (current.current === generation) setBusy(false);
    }
  }
  const action = controller
    ? "pilot.prepare"
    : kind === "new"
      ? "pilot.issue"
      : "pilot.return";
  return (
    <details
      className="portal-card pilot-access"
      onToggle={(e) => {
        if (!e.currentTarget.open) clear();
      }}
    >
      <summary>{t(action)}</summary>
      <p>
        {t(
          controller
            ? "pilot.controllerHelp"
            : kind === "new"
              ? "pilot.issueHelp"
              : "pilot.returnHelp",
        )}
      </p>
      {result ? (
        <>
          <label className="portal-field">
            {t(controller ? "pilot.reference" : "pilot.pass")}
            <input
              spellCheck={false}
              autoComplete="off"
              readOnly
              value={result.value}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
          <p role="status">
            {t("pilot.expires")}{" "}
            <time dateTime={new Date(result.until).toISOString()}>
              {new Date(result.until).toLocaleString(
                language === "bg" ? "bg-BG" : "en-GB",
                { timeZoneName: "short" },
              )}
            </time>
          </p>
          <button
            type="button"
            className="button button--secondary"
            onClick={clear}
          >
            {t("pilot.hide")}
          </button>
        </>
      ) : (
        <>
          <label className="portal-check">
            <input
              className="budo-checkbox"
              type="checkbox"
              checked={checked}
              disabled={busy}
              onChange={(e) => setChecked(e.target.checked)}
            />
            {t("pilot.acknowledge")}
          </label>
          <button
            type="button"
            className="button button--secondary"
            disabled={!checked || busy}
            onClick={() => void issue()}
          >
            {t(action)}
          </button>
          {failed && <p role="alert">{t("pilot.issueError")}</p>}
        </>
      )}
    </details>
  );
}

export function TesterEntry({
  eventId,
  onAdmission,
}: {
  eventId: string;
  onAdmission: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function redeem() {
    if (!input.current || busy) return;
    const pass = input.current.value.trim();
    input.current.value = "";
    setBusy(true);
    setError(false);
    try {
      if ((await portalApi(eventId).redeem(pass)).admitted !== true)
        throw Error();
      if (active.current) onAdmission();
    } catch {
      if (active.current) setError(true);
    } finally {
      if (active.current) setBusy(false);
    }
  }
  return (
    <form
      className="portal-card portal-recovery"
      onSubmit={(e) => {
        e.preventDefault();
        void redeem();
      }}
      autoComplete="off"
    >
      <h2>{t("pilot.entry")}</h2>
      <p>{t("pilot.entryHelp")}</p>
      <label htmlFor="pilot-pass">{t("pilot.pass")}</label>
      <div className="portal-copy-field">
        <input
          id="pilot-pass"
          ref={input}
          type="password"
          maxLength={180}
          required
          spellCheck={false}
          autoComplete="off"
        />
        <button
          className="button button--primary"
          disabled={busy}
          type="submit"
        >
          {t("pilot.enter")}
        </button>
      </div>
      {error && <p role="alert">{t("pilot.invalid")}</p>}
    </form>
  );
}
