import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LandingPage } from "../pages/LandingPage.tsx";
import { LoginPage } from "../pages/LoginPage.tsx";
import { AuthShell } from "./AuthShell.tsx";
import { useI18n } from "../i18n/index.ts";
import { auth, useAuth } from "./runtime.ts";
import {
  isLoginPath,
  loginHref,
  replaceAuthLocation,
  safeReturnTo,
} from "./routing.ts";
import "./auth.css";
import { InvitationPage } from "../pages/InvitationPage.tsx";
import { readInvitationToken } from "../services/invitations.ts";
import { AccountSafetyPage } from "../pages/AccountSafetyPage.tsx";
import { SignupPage } from "../pages/SignupPage.tsx";
import { signupAvailability } from "./signup.ts";

// Keep protected editors mounted. A native recovery modal owns focus and makes
// older native dialogs inactive; scoped concealment also covers their top layer.
function ProtectedSession({ children, uncertain, feedback, label }: {
  children: ReactNode;
  uncertain: boolean;
  feedback: ReactNode;
  label: string;
}) {
  const content = useRef<HTMLDivElement>(null);
  const recovery = useRef<HTMLDialogElement>(null);
  const saved = useRef<{ target: HTMLElement | null; href: string; epoch: number } | null>(null);

  useLayoutEffect(() => {
    const root = content.current!;
    const dialog = recovery.current!;
    if (uncertain) {
      const active = document.activeElement;
      saved.current = {
        target: active instanceof HTMLElement && root.contains(active) ? active : null,
        href: window.location.href,
        epoch: auth.getRevision(),
      };
      // Move focus before applying aria-hidden, including when a protected
      // showModal() dialog currently makes the rest of the document inert.
      dialog.showModal();
      dialog.focus({ preventScroll: true });
      root.inert = true;
      root.setAttribute("aria-hidden", "true");
      root.dataset.sessionConcealed = "";

      // A protected dialog can mount from a late route/effect while verification
      // is pending. Reassert only this boundary's top-layer focus owner, without
      // closing the editor or changing its component state.
      const observer = new MutationObserver((records) => {
        const opensModal = records.some((record) =>
          record.type === "attributes"
            ? record.target instanceof HTMLDialogElement && record.target.open && record.target.matches(":modal")
            : [...record.addedNodes].some((node) => node instanceof Element &&
              (node.matches("dialog[open]") || node.querySelector("dialog[open]"))),
        );
        if (opensModal && root.isConnected && dialog.isConnected &&
          auth.getSnapshot().status === "reconnecting") {
          dialog.close();
          dialog.showModal();
          dialog.focus({ preventScroll: true });
        }
      });
      observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
      return () => observer.disconnect();
    }

    root.inert = false;
    root.removeAttribute("aria-hidden");
    delete root.dataset.sessionConcealed;
    const ownedFocus = recovery.current?.contains(document.activeElement) ?? false;
    const previous = saved.current;
    saved.current = null;
    dialog.close();
    if (!ownedFocus || !auth.isVerified() || !previous) return;
    const target = previous.href === window.location.href && previous.epoch === auth.getRevision()
      ? previous.target : root.querySelector<HTMLElement>("#main-content");
    if (target?.isConnected && root.contains(target) &&
      !target.closest('[inert], [aria-hidden="true"]') && !target.matches(":disabled") &&
      getComputedStyle(target).visibility === "visible" && target.getClientRects().length) {
      target.focus({ preventScroll: true });
    }
  }, [uncertain]);

  useLayoutEffect(() => {
    const dialog = recovery.current;
    return () => { saved.current = null; dialog?.close(); };
  }, []);

  return <>
    <div ref={content} className="session-protected">{children}</div>
    <dialog ref={recovery} className={uncertain ? "session-recovery" : "session-recovery--idle"}
      aria-label={label} tabIndex={-1} onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Tab") {
          event.preventDefault();
          const target = event.currentTarget.querySelector<HTMLButtonElement>("button:not(:disabled)");
          (target ?? event.currentTarget).focus({ preventScroll: true });
        }
      }}>
      <div role="status" aria-live="polite">{feedback}</div>
    </dialog>
  </>;
}

export function AuthBoundary({ children }: { children: ReactNode }) {
  const state = useAuth();
  const { t, language } = useI18n();
  const [location, setLocation] = useState(() => window.location.href);
  const hadSession = useRef(false);
  const retryAttempt = useRef(0);
  const url = new URL(location);
  const atRoot = url.pathname === "/";
  const atLogin = isLoginPath(url.pathname);
  const atSignup = url.pathname === "/signup";
  const [signupEnabled, setSignupEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void signupAvailability(
      AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
    ).then((enabled) => {
      if (!controller.signal.aborted) setSignupEnabled(enabled);
    });
    return () => controller.abort();
  }, []);
  const atInvitation = url.pathname.startsWith("/invite/");
  const safety =
    url.pathname === "/forgot-password"
      ? "forgot"
      : url.pathname === "/reset-password"
        ? "reset"
        : url.pathname === "/verify-email"
          ? "verify"
          : null;
  const returnTo = safeReturnTo(url.searchParams.get("returnTo"));

  useEffect(() => {
    void auth.refresh();
    const recheck = () => {
      if (document.visibilityState === "visible") void auth.revalidate();
    };
    const onLocation = () => {
      setLocation(window.location.href);
    };
    window.addEventListener("popstate", onLocation);
    window.addEventListener("focus", recheck);
    window.addEventListener("online", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("popstate", onLocation);
      window.removeEventListener("focus", recheck);
      window.removeEventListener("online", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);

  useEffect(() => {
    if (state.status === "authenticated") retryAttempt.current = 0;
    if (state.status !== "reconnecting" || !state.error || retryAttempt.current >= 3) return;
    const timer = setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      ++retryAttempt.current;
      void auth.refresh();
    }, 1_000 * 2 ** retryAttempt.current);
    return () => clearTimeout(timer);
  }, [state.status, state.error]);

  useEffect(() => {
    if (state.status === "authenticated") {
      hadSession.current = true;
      if (atLogin || atSignup) replaceAuthLocation(returnTo);
    } else if (
      state.status === "unauthenticated" &&
      (!atRoot || hadSession.current) &&
      !atLogin &&
      !atSignup &&
      !atInvitation &&
      !safety
    ) {
      replaceAuthLocation(
        loginHref(
          window.location.pathname + window.location.search,
          hadSession.current,
        ),
      );
      hadSession.current = false;
    }
  }, [
    state.status,
    atRoot,
    atLogin,
    atSignup,
    atInvitation,
    returnTo,
    location,
    safety,
  ]);

  // Only the exact public root can render before the session is confirmed.
  if (atRoot && state.status !== "authenticated" && !hadSession.current)
    return <LandingPage signupEnabled={signupEnabled} />;

  if (
    state.status === "loading" ||
    (state.status === "authenticated" && (atLogin || atSignup))
  ) {
    return (
      <AuthShell>
        <div className="auth-check" role="status">
          <p>{t("auth.checking")}</p>
        </div>
      </AuthShell>
    );
  }
  if (safety)
    return <AccountSafetyPage key={url.pathname + url.search} mode={safety} />;
  if (atSignup) return <SignupPage enabled={signupEnabled} />;
  if (atInvitation)
    return (
      <InvitationPage
        key={url.pathname}
        token={readInvitationToken(url.pathname)}
      />
    );
  if (state.status === "unauthenticated") {
    return (
      <LoginPage
        signupEnabled={signupEnabled === true}
        bootstrapError={state.error}
        expired={url.searchParams.get("reason") === "expired"}
      />
    );
  }
  const uncertain = state.status === "reconnecting";
  const feedback = (
    <>
      <p>{language === "bg"
        ? "Проверяваме сесията. Работата Ви е запазена. Изчакайте връзката да се възстанови."
        : "Verifying your session. Your work is preserved. Waiting for the connection to recover."}</p>
      {uncertain && state.error && <button className="button button--secondary" onClick={() => { retryAttempt.current = 0; void auth.refresh(); }}>
        {language === "bg" ? "Опитай отново" : "Try again"}
      </button>}
    </>
  );
  if (!state.user) return <AuthShell><div className="session-recovery" role="status" aria-live="polite">{feedback}</div></AuthShell>;
  return <ProtectedSession key={state.user.id} uncertain={uncertain} feedback={feedback}
    label={language === "bg" ? "Проверка на сесията" : "Session verification"}>
    {children}
  </ProtectedSession>;
}
