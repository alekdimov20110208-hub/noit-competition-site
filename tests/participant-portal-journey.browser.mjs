// SPDX-License-Identifier: GPL-3.0-only
// PORTAL-HOSTED-04, extending the accepted PH02 journey. Run via tools/run.py. No server, database or credentials from the caller.
import { createRequire } from "node:module";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import {
  runtime,
  caseDir,
  localTarget,
  provision,
  files,
  read,
  digest,
  host,
} from "./helpers/journey-database.mjs";

import { deriveAttendance } from "../server/src/participant-portal/projection.ts";
import { privateIdentifier } from "../server/src/operations/crypto.ts";
import { intakePolicy } from "../server/src/participant-portal/policy.ts";
import { lifecycleContext } from "../server/src/participant-portal/lifecycle-repository.ts";
assert(
  process.argv.length === 2 ||
    (process.argv.length === 3 &&
      [
        "--recovery",
        "--hosted",
        "--compiled",
        "--edge",
        "--compiled-edge",
        "--upgrade",
        "--compiled-upgrade",
        "--capacity",
        "--compiled-capacity",
        "--duration",
        "--compiled-duration",
      ].includes(process.argv[2])),
);
const recovery = process.argv[2] === "--recovery";
const compiled = process.argv[2]?.startsWith("--compiled") ?? false;
const edge = process.argv[2]?.endsWith("edge") ?? false;
const upgrade = process.argv[2]?.endsWith("upgrade") ?? false;
const capacity = process.argv[2]?.endsWith("capacity") ?? false;
const duration = process.argv[2]?.endsWith("duration") ?? false;
const hosted =
  duration ||
  capacity ||
  upgrade ||
  compiled ||
  edge ||
  process.argv[2] === "--hosted";
let off = false;
const evidence = {
  compiled,
  hosted,
  edge,
  upgrade,
  capacity,
  duration,
  variant: duration
    ? compiled
      ? "four-hours-elapsed"
      : "duration-protocol"
    : capacity
      ? "small-seminar-quotas"
      : upgrade
        ? "known-good-upgrade-and-overlap"
        : hosted
          ? edge
            ? "permanent-controls"
            : "permanent-journey"
          : recovery
            ? "code-recovery-and-organizer-removal"
            : "requested-withdrawal",
  started: new Date().toISOString(),
  checks: [],
  requests: {},
  servers: [],
  external: 0,
  shutdownReads: 0,
  blockedUnknown: 0,
  pageErrors: 0,
  internalErrors: 0,
};
let step = "environment",
  db,
  browser,
  worker,
  origin,
  lab,
  active;
const setStep = (s) => {
  step = s;
};
const check = (id, ok, details = {}) => {
  if (evidence.checks.some((c) => c.id === id))
    throw Error("duplicate checkpoint " + id);
  evidence.checks.push({ id, ok: !!ok, ...details });
  if (!ok) {
    step = id;
    throw Error("assertion");
  }
};
const random = () => randomBytes(32).toString("base64");
const secrets = {
  BETTER_AUTH_SECRET: random(),
  RATE_LIMIT_HMAC_KEY: random(),
  EMAIL_OUTBOX_KEY_ID: "local",
  EMAIL_OUTBOX_KEYS: JSON.stringify({ local: random() }),
};
const fixture = ["organizer", "member"].map((label) => ({
  label,
  email: label + "-" + randomUUID() + "@example.invalid",
  name: "Journey " + label,
  password: randomBytes(24).toString("hex"),
}));
const safeFailure = (e) => ({
  kind: String(e.name).slice(0, 40),
  code: /^[A-Z0-9_]{3,48}$/.test(e?.code) ? e.code : undefined,
  frames: String(e.stack)
    .split("\n")
    .slice(1)
    .flatMap((l) => l.match(/[\w-]+\.(?:mjs|ts|js):\d+:\d+/g) ?? [])
    .slice(0, 6),
});
let shadow;
const peers = new Set();
async function startServer(
  overlap = false,
  historicalReference,
  predecessor = false,
) {
  const baseline = predecessor || (upgrade && !evidence.servers.length);
  const enabled = !!historicalReference || (!baseline && !off);
  if (overlap) assert(worker && !shadow && upgrade);
  const port = origin && !overlap ? Number(new URL(origin).port) : 0;
  const child = fork(resolve("tests/helpers/journey-web.mjs"), [], {
    env: {
      ...process.env,
      NODE_ENV: "development",
      HOST: host,
      BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "true",
    },
    execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const wait = Promise.race([
    once(child, "message").then(([msg]) => msg),
    once(child, "exit").then(() => {
      throw Error("worker exited");
    }),
  ]);
  child.send({
    target: lab.target,
    web: lab.web,
    operational: secrets,
    enabled,
    historicalReference,
    compiled,
    baseline,
    accounts: origin ? null : fixture,
    port,
  });
  const ready = await wait;
  if (!ready.ok) {
    evidence.worker = ready;
    throw Error("backend failed");
  }
  if (overlap) shadow = child;
  else worker = child;
  assert.match(ready.origin, /^https:\/\/127\.0\.0\.1:\d+$/);
  if (port) assert.equal(ready.origin, origin);
  if (!overlap) origin = ready.origin;
  peers.add(ready.origin);
  evidence.servers.push({
    pid: ready.pid,
    port: Number(new URL(ready.origin).port),
    baseline,
    overlap,
    guardChecks: ready.guardChecks,
  });
  if (hosted && !baseline) {
    check(
      "server." + evidence.servers.length + ".http-preconditions",
      ready.guardChecks.length === (enabled ? 27 : 7) &&
        ready.guardChecks.includes("runtime.rejected-zero-acquisitions") &&
        ready.guardChecks.includes("runtime.no-registration-handler"),
      { guards: ready.guardChecks.length },
    );
  } else assert.deepEqual(ready.guardChecks, []);
  check(
    "server." + evidence.servers.length + ".origin-and-catalog",
    ready.pid === child.pid &&
      ready.hosted === hosted &&
      ready.compiled === compiled &&
      ready.baseline === baseline &&
      ready.enabled === (!hosted || enabled) &&
      new Set(evidence.servers.map((s) => s.pid)).size ===
        evidence.servers.length,
  );
}
async function stopServer(extra = false) {
  const child = extra ? shadow : worker;
  if (!child) return;
  if (extra) shadow = null;
  else worker = null;
  const number = evidence.servers.findIndex((x) => x.pid === child.pid) + 1;
  assert(number > 0);
  peers.delete("https://127.0.0.1:" + evidence.servers[number - 1].port);
  const exit = once(child, "exit"),
    response = once(child, "message");
  child.send("close");
  const [status] = await exit;
  assert.equal(status, 0);
  const [msg] = await response;
  check(
    "server." + number + ".no-email-or-outbound",
    msg.closed &&
      msg.outside === 0 &&
      msg.logCount === 0 &&
      msg.peak.leases <= 3 &&
      msg.peak.waiting <= 64,
    { peak: msg.peak },
  );
}
const api = "/api/events/";

async function tab(width = 1410, lang = "en") {
  const ctx = await browser.newContext({
    locale: lang === "bg" ? "bg-BG" : "en-GB",
    timezoneId: "Europe/Sofia",
    viewport: { width, height: width > 1200 ? 1400 : 900 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });

  await ctx.route("**/*", (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (!peers.has(target.origin)) {
      // The UI can poll through a controlled restart. Keep blocking a stopped
      // socket, including any port that might be reused, without misclassifying
      // a known same-origin GET as Internet egress. Never record the full URL.
      const duringStop =
        !worker &&
        !!origin &&
        target.origin === origin &&
        target.protocol === "https:" &&
        target.hostname === host &&
        !target.username &&
        !target.password &&
        request.method() === "GET" &&
        target.pathname.startsWith("/api/") &&
        evidence.servers.some(
          (s) => s.port === Number(target.port) && !s.overlap,
        );
      if (duringStop) evidence.shutdownReads++;
      else if (target.origin === origin) evidence.blockedUnknown++;
      else evidence.external++;
      return route.abort();
    }
    return route.continue();
  });
  await ctx.addInitScript((language) => {
    if (
      location.protocol === "https:" &&
      !localStorage.getItem("budograph.preferences.v1")
    )
      localStorage.setItem(
        "budograph.preferences.v1",
        JSON.stringify({ version: 1, language, theme: "light" }),
      );
  }, lang);
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  page.on("pageerror", () => {
    evidence.pageErrors++;
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (!path.startsWith("/api/")) return;
    const safe = path
      .replace(/\/invitations\/[^/]+\//g, "/invitations/:private/")
      .replace(/[a-f0-9-]{36}/gi, ":id")
      .replace(/[A-Za-z0-9_-]{43,}/g, ":redacted");
    const key =
      response.request().method() + " " + safe + " " + response.status();
    evidence.requests[key] = (evidence.requests[key] ?? 0) + 1;
    if (response.status() >= 500) evidence.internalErrors++;
  });
  return page;
}
const focus = (page) => {
  active = page;
  return page;
};
const button = (p, name) =>
  p.getByRole("button", { name, exact: typeof name === "string" });
const choose = async (p, id, label) => {
  setStep("choose." + id);
  const select = p.locator("#" + id + ",#" + id + "-trigger");
  if ((await select.evaluate((el) => el.tagName)) === "SELECT")
    await select.selectOption({ label });
  else {
    await select.evaluate((el) =>
      el.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    await select.focus();
    await select.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r(true))),
        ),
    );
    await select.press("Enter");
    const option = p.getByRole("option", { name: label, exact: true });
    await option.waitFor({ state: "visible" });
    await option.click();
    await soon(async () => (await select.innerText()).trim() === label);
  }
};
const visible = (l) => l.first().waitFor({ state: "visible" });
const waitR = (page, path, method = "POST") =>
  page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === path && r.request().method() === method,
  );
const soon = async (fn, ms = 6500) => {
  const end = Date.now() + ms;
  do {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 75));
  } while (Date.now() < end);
  throw Error("condition not reached");
};
async function http(page, path, method = "GET", body, extra = {}) {
  assert(path.startsWith("/api/") && !path.includes("://"));
  return page.evaluate(
    async ({ path, method, body, extra }) => {
      const res = await fetch(path, {
        method,
        headers: {
          ...(body
            ? { "Content-Type": "application/json", "x-budograph-portal": "1" }
            : {}),
          ...extra,
        },
        body: body ? JSON.stringify(body) : undefined,
        credentials: "same-origin",
        cache: "no-store",
      });
      const json =
        path === "/api/auth/sign-up/email" && res.status === 404
          ? null
          : await res.json();
      return {
        status: res.status,
        json,
        retry: Number(res.headers.get("retry-after")),
        cache: res.headers.get("cache-control"),
        referrer: res.headers.get("referrer-policy"),
      };
    },
    { path, method, body, extra },
  );
}
async function login(account) {
  setStep("auth." + account.label);
  const p = focus(await tab());
  await p.goto(origin + "/");
  await p.locator("a.landing-header-login").click();
  await p.locator("#login-email").fill(account.email);
  await p.locator("#login-password").fill(account.password);
  const authenticated = waitR(p, "/api/auth/sign-in/email");
  await p.locator("button[type=submit]").click();
  const result = await authenticated;
  check(
    step,
    result.ok() &&
      (await p.context().cookies()).some(
        (c) => c.secure && c.httpOnly && c.name.includes("session_token"),
      ),
    { status: result.status() },
  );
  await p.locator("#login-email").waitFor({ state: "hidden" });
  return p;
}
const day = (d) =>
  new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
async function newEvent(p, label, date) {
  setStep("A." + label + ".new");
  await p.goto(origin + "/events/new");
  await p.locator("#event-name").fill("Journey " + label);
  await choose(p, "event-type", "Martial arts seminar");
  for (const [key, val] of Object.entries({
    startDate: date,
    endDate: date,
    timezone: "Europe/Sofia",
  }))
    await p.locator("#event-" + key).fill(val);
  const reply = waitR(p, "/api/events");
  await p.locator(".event-form button[type=submit]").click();
  const res = await reply;
  check("A." + label + ".create", res.ok(), { status: res.status() });
  await p.waitForURL(/\/events\/[a-f0-9-]{36}/);
  const id = new URL(p.url()).pathname.split("/")[2];
  assert.match(id, /^[a-f0-9-]{36}$/);
  return id;
}

const portal = (id) => api + id + "/participant-portal";
const pageAt = (p, id, path) => p.goto(origin + "/events/" + id + "/" + path);
const parts = ["Group A", "Group B"];
const club = ["Club North", "Club South"];
async function setProgram(p, id, full = true) {
  const prefix = full ? "A" : "G.secondary";
  setStep(prefix + ".seminar");
  await pageAt(p, id, "seminar-operations");
  const change = (name) => button(p.locator(".ps-tabs"), name).click();
  const plus = async (title) => {
    setStep(prefix + ".add." + title);
    const area = p
      .locator(".ps-section")
      .filter({ has: p.getByRole("heading", { name: title, exact: true }) });
    await button(area, "Add").click();
  };
  const field = (k, v) => p.locator("#ps-" + k).fill(String(v));
  const confirm = () => p.locator(".ps-confirmation input").check();
  const tick = (label) =>
    p
      .locator(".ps-options")
      .getByRole("checkbox", { name: label, exact: true })
      .check();
  const save = async (kind, label) => {
    setStep(prefix + ".save." + label);
    const reply = waitR(p, api + id + "/seminar/entities/" + kind);
    const submit = p.locator(".sheet-actions button[type=submit]");
    await submit.click();
    const res = await reply;
    check(step, res.ok(), { status: res.status() });
    await submit.waitFor({ state: "hidden" });
  };
  await change("People and groups");
  for (const n of full ? [0, 1] : [0]) {
    await plus("Clubs");
    await field("label", club[n]);
    await choose(p, "ps-confirmation", "Organizer confirmed");
    await save("clubs", "club" + n);
    await plus("Groups");
    await field("label", parts[n]);
    await field("expectedHeadcount", n + 2);
    await choose(p, "ps-clubId", club[n]);
    await confirm();
    await save("groups", "group" + n);
  }
  await plus("Instructors");
  await field("label", "Synthetic coach");
  for (const s of [
    "Aikido · Foundations",
    "Jo",
    ...(full ? parts : [parts[0]]),
  ])
    await tick(s);
  await confirm();
  await button(p, "Add availability").click();
  await save("instructors", "coach");
  await change("Resources");
  await plus("Tatami and training spaces");
  await field("label", "Test mat");
  await field("configuredCapacity", 12);
  await button(p, "Add availability").click();
  await save("zones", "zone");
  await plus("Equipment");
  await field("label", "Jo pool");
  await field("totalUnits", 5);
  await save("equipmentPools", "pool");
  await change("Program");
  for (const [i, title] of ["North training", "South training", "Shared Jo"]
    .slice(0, full ? 3 : 1)
    .entries()) {
    setStep(prefix + ".session." + i);
    await p.getByTestId("ps-add-session").click();
    await field("title", title);
    if (i === 2) await choose(p, "ps-practiceType", "Jo");
    const time = (key, value) =>
      p
        .getByTestId("ps-" + key)
        .locator("input")
        .nth(1)
        .fill(value);
    await time("startLocal", ["09:00", "12:00", "15:00"][i]);
    await time("endLocal", ["10:00", "13:00", "16:00"][i]);
    await choose(p, "ps-instructorId", "Synthetic coach");
    await choose(p, "ps-zoneId", "Test mat");
    for (const name of i === 2 ? parts : [parts[i]]) await tick(name);
    if (i === 2) await p.locator(".ps-equipment-grid input").fill("5");
    await confirm();
    await save("sessions", "session" + i);
  }
  const value = await http(p, api + id + "/seminar");
  const v = value.json.view ?? value.json;
  const manual = v.program.groups
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((g) => g.expectedHeadcount);
  if (!full) {
    check(
      prefix + ".manual-canonical",
      value.status === 200 &&
        manual.join() === "2" &&
        v.program.sessions.length === 1 &&
        v.validation.outcome === "constraints_satisfied",
    );
    return;
  }
  check(
    "A.manual-canonical",
    value.status === 200 &&
      manual.join() === "2,3" &&
      v.program.sessions.length === 3 &&
      v.program.equipmentPools[0].totalUnits === 5 &&
      v.program.sessions.find((s) => s.practiceType === "jo")?.equipment[0]
        ?.quantity === 5 &&
      v.validation.outcome === "constraints_satisfied",
    {
      manual,
      validation: v.validation.outcome,
      findings: v.validation.findings.map((f) => f.code),
    },
  );
}

async function preflightOpening(owner, id, saved, originalConfig) {
  setStep("I.open-contract");
  const path = admin(id, "config");
  const send = (
    v,
    config,
    revision = saved.expectedProgramRevision,
    groupDisplay = saved.groupDisplay,
  ) =>
    http(owner, path, "PUT", {
      ...saved,
      expectedConfigVersion: v,
      expectedProgramRevision: revision,
      config,
      groupDisplay,
      operationKey: randomUUID(),
    });
  const tryOpen = (expectedConfigVersion) =>
    http(owner, admin(id, "availability"), "POST", {
      expectedConfigVersion,
      operationKey: randomUUID(),
      noticeApproved: true,
      availability: "OPEN",
    });
  const initial = originalConfig.version;
  const config = saved.config;
  for (const [tag, override] of [
    ["missing", { disciplineKey: null }],
    ["unsupported", { disciplineKey: "karate" }],
    ...["contactEmail", "experienceText", "personalEquipment"].map((key) => [
      key,
      { fieldPolicy: { ...config.fieldPolicy, [key]: true } },
    ]),
  ]) {
    const r = await send(initial, { ...config, ...override });
    check(
      "I.reject-" + tag,
      r.status === 400 && r.json.code === "UNSUPPORTED_CONFIGURATION",
      { status: r.status, code: r.json.code },
    );
  }
  const badGroup = await send(
    initial,
    config,
    undefined,
    saved.groupDisplay.slice(1),
  );
  check(
    "I.unmatched-display",
    badGroup.status === 400 &&
      (await http(owner, path)).json.state.config.version === initial,
    { status: badGroup.status },
  );
  const seminar = api + id + "/seminar";
  const change = async (n) => {
    const x = (await http(owner, seminar)).json;
    const { program, revision } = x.view ?? x;
    const { id: zone, ...other } = program.zones[0];
    const y = await http(owner, seminar + "/entities/zones/" + zone, "PUT", {
      expectedRevision: revision,
      entity: { ...other, configuredCapacity: n },
    });
    check("I.zone-capacity-" + n, y.status === 200, { status: y.status });
    const v = (await http(owner, seminar)).json;
    return v.view ?? v;
  };
  const broken = await change(1);
  const stale = await tryOpen(initial);
  check(
    "I.refuse-stale-snapshot",
    stale.status === 409 &&
      stale.json.code === "CONFIG_REFRESH_REQUIRED" &&
      broken.validation.outcome !== "constraints_satisfied",
    { status: stale.status, code: stale.json.code },
  );
  const first = await send(initial, config, broken.revision);
  check(
    "I.save-conflicted-only-closed",
    first.status === 200 && first.json.availability === "CLOSED",
    { status: first.status },
  );
  const denied = await tryOpen(first.json.configVersion);
  const checked = await http(owner, path);
  check(
    "I.native-resource-blocks-open",
    denied.status === 409 &&
      denied.json.code === "NATIVE_INPUT_UNAVAILABLE" &&
      checked.json.openingBlocker === "NATIVE_INPUT_UNAVAILABLE" &&
      checked.json.state.config.availability === "CLOSED" &&
      !checked.json.state.publicEntryEnabled,
    { status: denied.status, code: denied.json.code },
  );
  await owner.reload();
  await visible(button(owner, "Open registration"));
  check(
    "I.ui-native-gate",
    await button(owner, "Open registration").isDisabled(),
  );
  const restored = await change(12);
  const repaired = await send(
    first.json.configVersion,
    config,
    restored.revision,
  );
  check(
    "I.restore-valid-program",
    repaired.status === 200 &&
      restored.validation.outcome === "constraints_satisfied" &&
      (await http(owner, path)).json.openingBlocker === null,
    { status: repaired.status },
  );
  await owner.reload();
  await visible(button(owner, "Open registration"));
}

async function independentEvents(owner, id, url) {
  const first = await register(id, url, 0);
  setStep("I.private-read-interrupted");
  const failed = await tab();
  const failRead = (route) => route.abort();
  const target = origin + portal(id) + "/self";
  await failed.route(target, failRead);
  await failed.goto(url);
  await visible(failed.locator(".portal-state [role=alert]"));
  check(
    "I.unknown-self-no-second-start",
    !(await button(failed, "Start a request").count()) &&
      !(await failed.locator("#portal-name").count()),
  );
  await failed.unroute(target, failRead);
  await failed.reload();
  await visible(button(failed, "Start a request"));
  await failed.context().close();
  const other = await login(fixture[1]);
  const second = await newEvent(other, "secondary", day(28));
  await setProgram(other, second, false);
  const url2 = await settings(other, second, false);
  const another = await register(second, url2, 3);
  check(
    "I.independent-requests",
    second !== id && first.request !== another.request && url !== url2,
  );
  setStep("I.authority");
  for (const [label, p, foreign] of [
    ["A", owner, second],
    ["B", other, id],
    ["guest", first.p, id],
  ]) {
    const status = label === "guest" ? 401 : 403;
    const cfg = (
      await http(foreign === id ? owner : other, admin(foreign, "config"))
    ).json.state.config.version;
    const calls = [
      await http(p, admin(foreign, "config")),
      await http(p, admin(foreign, "requests")),
      await http(p, pub(foreign, "previews"), "POST", {}),
      await http(p, admin(foreign, "availability"), "POST", {
        expectedConfigVersion: cfg,
        operationKey: randomUUID(),
        availability: "CLOSED",
      }),
    ];
    check(
      "I.authority." + label,
      calls.every((r) => r.status === status && hiddenBody(r.json)),
      { statuses: calls.map((r) => r.status) },
    );
  }
  const guest = focus(await tab(360, "bg"));
  await guest.goto(url);
  await visible(button(guest, "Имам личен код"));
  for (const [theme, system, expected] of [
    ["dark", "light", "dark"],
    ["system", "dark", "dark"],
    ["system", "light", "light"],
    ["light", "dark", "light"],
  ]) {
    await guest.emulateMedia({ colorScheme: system });
    await guest.evaluate(
      (theme) =>
        localStorage.setItem(
          "budograph.preferences.v1",
          JSON.stringify({ version: 1, language: "bg", theme }),
        ),
      theme,
    );
    await guest.reload();
    await visible(button(guest, "Имам личен код"));
    const fact = await guest.evaluate(() => ({
      language: document.documentElement.lang,
      theme: document.documentElement.dataset.theme,
      width: window.innerWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    check(
      "I.theme." + theme + "." + system,
      fact.language === "bg" &&
        fact.theme === expected &&
        fact.width === 360 &&
        fact.scroll <= fact.width,
      fact,
    );
  }
  await button(guest, "Имам личен код").click();
  check(
    "I.masked-code",
    (await guest.locator("#portal-enter-code").getAttribute("type")) ===
      "password" && !(await guest.locator("#pilot-pass").count()),
  );
  await guest.locator("#portal-enter-code").fill(first.code);
  await guest.locator(".portal-recovery button").click();
  await soon(
    async () =>
      (await http(guest, portal(id) + "/self")).json.requestId ===
      first.request,
  );
  check(
    "I.bg-return",
    !(await guest.locator("#portal-private-code").count()) &&
      guest.url() === url,
  );
  const illegal = await http(
    first.p,
    portal(second) + "/access/exchange",
    "POST",
    { code: first.code },
  );
  const otherCookie = await http(first.p, portal(second) + "/self");
  check(
    "I.foreign-auth-denied",
    illegal.status === 401 &&
      otherCookie.status === 401 &&
      [illegal, otherCookie].every((x) => hiddenBody(x.json)),
  );
  const self = await http(first.p, portal(id) + "/self");
  check(
    "I.own-cookie-preserved",
    self.json.requestId === first.request &&
      self.cache.includes("private") &&
      self.cache.includes("no-store"),
  );
  const unknown = await http(first.p, portal(randomUUID()));
  check(
    "I.no-enumeration",
    unknown.status === 404 && hiddenBody(unknown.json) && !unknown.json.eventId,
  );
  const version = (await http(other, admin(second, "config"))).json.state.config
    .version;
  const replay = await http(
    another.p,
    portal(second) + "/access/start",
    "POST",
    another.startIntent,
  );
  const roots = await db.one(
    "SELECT count(*)::int n FROM public.portal_registration WHERE event_id=$1",
    [second],
  );
  check(
    "I.start-replay",
    replay.status === 409 &&
      replay.json.code === "ALREADY_STARTED" &&
      !replay.json.privateCode &&
      roots.n === 1,
    { status: replay.status, roots: roots.n },
  );
  await availability(other, second, "CLOSED", "I.sibling");
  const after = await http(another.p, portal(second));
  const denied = await http(
    another.p,
    portal(second) + "/access/start",
    "POST",
    { expectedConfigVersion: version + 1, operationKey: randomUUID() },
  );
  const primary = await http(first.p, portal(id));
  check(
    "I.independent-close",
    denied.status === 409 &&
      after.json.availability === "CLOSED" &&
      !after.json.eventId &&
      primary.json.canStart &&
      (await http(first.p, portal(id) + "/self")).json.requestId ===
        first.request &&
      (await http(another.p, portal(second) + "/self")).json.requestId ===
        another.request,
  );
  const starts = await db.one(
    "SELECT count::int AS used FROM budograph_private.rate_counter WHERE key_hash=$1",
    [
      privateIdentifier(
        secrets.RATE_LIMIT_HMAC_KEY,
        "portal-d3-v2:start:900000:event",
        second,
      ),
    ],
  );
  check("I.closed-link-no-start-quota", starts.used === 2, {
    used: starts.used,
  });
  await availability(other, second, "OPEN", "I.sibling-reopen");
  const revoked = await http(
    other,
    admin(second, "requests/" + another.request + "/access/revoke"),
    "POST",
    { expectedCodeVersion: 1, operationKey: randomUUID() },
  );
  const renewed = await http(
    another.p,
    portal(second) + "/access/session",
    "POST",
    {
      action: "REFRESH",
      expectedSessionVersion: 1,
      operationKey: randomUUID(),
    },
  );
  const key = await http(
    another.p,
    portal(second) + "/access/exchange",
    "POST",
    { code: another.code },
  );
  check(
    "I.revoked-no-refresh-or-exchange",
    revoked.status === 200 && renewed.status === 401 && key.status === 401,
    { statuses: [revoked.status, renewed.status, key.status] },
  );
  await availability(other, second, "CLOSED", "I.sibling-final");
  const clean = await accountCounts();
  check(
    "I.no-external-work",
    clean.users === 2 &&
      clean.accounts === 2 &&
      clean.mails === 0 &&
      clean.invitations === 0,
    clean,
  );
}
async function settings(p, id, primary = true) {
  const prefix = primary ? "A" : "G.secondary";
  setStep(prefix + ".settings");
  await pageAt(p, id, "participant-portal");
  await p.locator("#portal-block-label").fill("Aikido workshop");
  await p
    .getByLabel("Discipline label (optional)", { exact: true })
    .fill("Aikido");
  await p
    .locator("#portal-notice-input")
    .fill("Training exercise. Synthetic participants only.");
  const groups = p.locator(".portal-group-editor");
  for (const i of primary ? [0, 1] : [0]) {
    const area = groups.filter({ hasText: club[i] });
    await area.locator("input[required]").fill(parts[i]);
  }
  const save = button(p, "Save closed configuration");
  const field = p.getByLabel(/^Discipline key/);
  const path = portal(id) + "/admin/config";
  setStep(prefix + ".discipline.blank");
  if (!hosted) await field.fill("");

  let writes = 0;
  const count = (req) => {
    if (new URL(req.url()).pathname === path && req.method() === "PUT")
      writes++;
  };
  p.on("request", count);
  if (!hosted)
    for (const [kind, bad] of [
      ["blank", ""],
      ["unsupported", "display-only"],
    ]) {
      await field.fill(bad);
      await save.click();
      check(
        prefix + ".discipline." + kind,
        !(await field.evaluate((el) => el.validity.valid)) &&
          writes === 0 &&
          (await http(p, path)).json.state === null,
      );
    }
  if (hosted)
    check(
      prefix + ".verified-discipline",
      (await field.inputValue()) === "aikido" && !(await field.isEditable()),
    );
  else await field.fill("aikido");
  const pending = waitR(p, path, "PUT");
  await save.click();
  const result = await pending;
  await visible(p.locator(".portal-availability-actions"));
  p.off("request", count);
  const state = (await http(p, path)).json.state;
  check(
    prefix + ".save-closed",
    result.ok() &&
      writes === 1 &&
      state.config.disciplineKey === "aikido" &&
      state.config.availability === "CLOSED" &&
      !state.publicEntryEnabled,
  );
  const closed = await http(p, portal(id));
  check(
    prefix + ".not-public-before-open",
    closed.status === 404 && hiddenBody(closed.json),
  );
  if (hosted) {
    const bad = await http(p, admin(id, "availability"), "POST", {
      expectedConfigVersion: state.config.version,
      operationKey: randomUUID(),
      availability: "OPEN",
    });
    check(
      prefix + ".notice-required",
      bad.status === 409 &&
        bad.json.code === "EXPLICIT_APPROVAL_REQUIRED" &&
        (await button(p, "Open registration").isDisabled()),
    );
  }
  if (edge && primary)
    await preflightOpening(
      p,
      id,
      result.request().postDataJSON(),
      state.config,
    );
  if (!primary && !hosted) {
    // The intake protocol can still store an older, registration-only configuration.
    // It must be obvious in the organizer UI and cannot be opened there.
    const input = result.request().postDataJSON();
    const legacy = await http(p, path, "PUT", {
      ...input,
      expectedConfigVersion: state.config.version,
      operationKey: randomUUID(),
      config: { ...input.config, disciplineKey: null },
    });
    assert.equal(legacy.status, 200);
    const denied = await http(p, portal(id) + "/admin/availability", "POST", {
      expectedConfigVersion: legacy.json.configVersion,
      availability: "OPEN",
      operationKey: randomUUID(),
    });
    check(
      "G.legacy-http-open-blocked",
      denied.status === 409 &&
        denied.json.code === "CONFIG_REFRESH_REQUIRED" &&
        (await http(p, path)).json.state.config.availability === "CLOSED",
      { status: denied.status },
    );
    await p.reload();
    await visible(
      p
        .locator("[role=alert]")
        .filter({ hasText: "To confirm participants, enter aikido" }),
    );
    check(
      "G.legacy-closed",
      (await button(p, "Open registration").isDisabled()) &&
        (await button(p, "Pause registration").isEnabled()) &&
        (await button(p, "Close registration").isEnabled()) &&
        (await field.inputValue()) === "",
    );
    await field.fill("aikido");
    const [fixed] = await Promise.all([waitR(p, path, "PUT"), save.click()]);
    await soon(() => button(p, "Open registration").isEnabled());
    const reread = await http(p, path);
    check(
      "G.legacy-repaired",
      fixed.ok() &&
        reread.json.state.config.disciplineKey === "aikido" &&
        reread.json.state.config.availability === "CLOSED",
    );
  }
  await availability(p, id, "OPEN", prefix);
  const link = await p.locator("#portal-public-link").inputValue();
  check(
    prefix + ".share-only-event-url",
    link ===
      (hosted ? "https://budograph-staging-d3.onrender.com" : origin) +
        "/register/" +
        id,
  );
  // Only the URL path is followed through the isolated loopback proxy.
  return origin + "/register/" + id;
}
async function availability(p, id, action, prefix) {
  setStep(prefix + "." + action);
  if (hosted && action === "OPEN")
    await p.locator("#portal-notice-approved").check();
  const response = waitR(p, portal(id) + "/admin/availability");
  await button(
    p,
    { OPEN: "Open", CLOSED: "Close", PAUSED: "Pause" }[action] +
      " registration",
  ).click();
  const res = await response;
  await visible(p.locator(".portal-status-badge--" + action.toLowerCase()));
  const persisted = (await http(p, portal(id) + "/admin/config")).json.state;
  check(
    prefix + ".availability." + action,
    res.ok() && persisted.config.availability === action,
  );
}
async function accountCounts() {
  return db.one(`SELECT (SELECT count(*)::int from public."user") users,
 (SELECT count(*)::int from public.account) accounts,(SELECT count(*)::int from public.session) sessions,
 (SELECT count(*)::int from public.event_invitation) invitations,
 (SELECT count(*)::int from public.event_member) members,
 (SELECT count(*)::int from budograph_private.email_outbox) mails`);
}
const people = [
  "Trainee Amber",
  "Trainee Blue",
  "Trainee Cedar",
  "Trainee Delta",
];
async function register(id, url, n) {
  const p = focus(await tab(n % 2 ? 390 : 1010));
  setStep("B.registration." + n);
  const path = portal(id);
  const seen = [];
  p.on("request", (r) => seen.push(new URL(r.url()).pathname));
  await p.goto(url);
  if (hosted) {
    await visible(button(p, "Start a request"));
    check(
      "B.direct-entry." + n,
      !(await p.locator("#pilot-pass,.pilot-access").count()) &&
        (await p.locator("body").innerText()).includes(
          "Training exercise. Synthetic participants only.",
        ),
    );
  }
  const started = waitR(p, path + "/access/start");
  await button(p, "Start a request").click();
  const response = await started;
  const code = await p.locator("#portal-private-code").inputValue();
  const cookies = await p.context().cookies();
  const session = cookies.find((c) => c.name === "__Host-bg_portal");
  check(
    "B.private-code-" + n,
    response.status() === 201 &&
      /^[A-Za-z0-9_-]{43}$/.test(code) &&
      session?.httpOnly &&
      session.secure &&
      session.sameSite === "Strict" &&
      session.path === "/" &&
      session.value !== code &&
      !cookies.some((c) => c.name.includes("session_token")) &&
      (await p.locator(".portal-continue").isDisabled()),
  );
  await p.locator(".portal-attestation input").check();
  await p.locator(".portal-continue").click();
  if (hosted) {
    const name = p.locator("#portal-name");
    check(
      "H.minimal." + n,
      (await name.isEditable()) &&
        (await name.inputValue()) === "" &&
        !(await p.locator("#portal-email,#portal-experience").count()) &&
        response.headers()["cache-control"].includes("private"),
    );
  }
  await p.locator("#portal-name").fill(people[n]);
  if (edge && n === 3)
    check(
      "I.only-available-club",
      !(await p.locator("#portal-club").count()) &&
        (await p.locator("body").innerText()).includes(club[0]),
    );
  else await choose(p, "portal-club", club[n === 0 || n === 3 ? 0 : 1]);
  setStep("B.submit." + n);
  await p.locator("#portal-adult").check();
  const submitted = waitR(p, path + "/requests");
  await button(p, "Submit request").click();
  const r = await submitted,
    saved = await r.json();
  check(
    "B.initial-" + n,
    r.status() === 201 &&
      saved.revision === 1 &&
      saved.workflow === "PENDING" &&
      !saved.replayed,
    { status: r.status() },
  );
  await visible(p.getByText("Submitted, awaiting review", { exact: true }));
  const own = await http(p, path + "/self");
  check(
    "B.pending-" + n,
    own.status === 200 &&
      own.json.requestId === saved.requestId &&
      own.json.workflow === "PENDING" &&
      !seen.some((s) => s.startsWith("/api/auth/") || s === "/api/me") &&
      p.url() === url &&
      (await p.evaluate(
        (code) =>
          ![localStorage, sessionStorage].some((s) =>
            JSON.stringify(s).includes(code),
          ),
        code,
      )),
  );
  if (n === 0) {
    const intent = r.request().postDataJSON();
    const replay = await http(p, path + "/requests", "POST", intent);
    const altered = await http(p, path + "/requests", "POST", {
      ...intent,
      declaration: hosted
        ? {
            ...intent.declaration,
            noticeVersion: intent.declaration.noticeVersion + 1,
          }
        : { ...intent.declaration, displayName: "Changed intent" },
    });
    if (hosted) {
      for (const [key, value] of [
        ["adultAttestation", false],
        ["contactEmail", "invented@example.invalid"],
        ["experienceText", "new"],
        ["personalEquipment", [{ kind: "jo", quantity: 1, otherLabel: null }]],
      ]) {
        const bad = await http(p, path + "/requests", "POST", {
          ...intent,
          operationKey: randomUUID(),
          declaration: { ...intent.declaration, [key]: value },
        });
        check(
          "H.minimal." + key,
          bad.status === 400 &&
            bad.json.code ===
              (key === "adultAttestation"
                ? "INVALID_INPUT"
                : "UNSUPPORTED_FIELDS"),
          { status: bad.status },
        );
      }
    }
    check(
      "G.submit-idempotent",
      replay.status === 200 &&
        replay.json.replayed === true &&
        replay.json.requestId === saved.requestId &&
        replay.json.revision === 1,
    );
    check(
      "G.changed-intent-refused",
      altered.status === 409 && altered.json.code === "IDEMPOTENCY_CONFLICT",
      { status: altered.status },
    );
  }
  return {
    p,
    code,
    request: saved.requestId,
    startIntent: response.request().postDataJSON(),
  };
}
async function initialFlow(p, id, url) {
  const entries = [];
  const before = await accountCounts();
  for (let n = 0; n < 4; n++) {
    entries.push(await register(id, url, n));
  }
  const after = await accountCounts();
  check(
    "B.separate-identities",
    new Set(entries.map((t) => t.code)).size === 4 &&
      new Set(entries.map((t) => t.request)).size === 4 &&
      JSON.stringify(before) === JSON.stringify(after) &&
      !after.mails &&
      !after.invitations,
    { before, after },
  );
  const counts = await db.one(
    `SELECT
 (SELECT count(*)::int FROM public.portal_registration WHERE event_id=$1 AND workflow='PENDING') pending,
 (SELECT count(*)::int FROM public.portal_registration_revision WHERE event_id=$1) revisions,
 (SELECT count(*)::int FROM public.portal_access WHERE event_id=$1 AND kind='CODE') codes,
 (SELECT count(*)::int FROM public.portal_access WHERE event_id=$1 AND kind='SESSION') sessions,
 (SELECT count(*)::int FROM public.portal_person WHERE event_id=$1) confirmed`,
    [id],
  );
  check(
    "B.four-durable",
    counts.pending === 4 &&
      counts.revisions === 4 &&
      counts.codes === 4 &&
      counts.sessions === 4 &&
      counts.confirmed === 0,
    counts,
  );
  if (hosted) {
    setStep("H.concurrent");
    // All four separate browsers read their own requests at the same time.
    // These are the two GETs performed by the real entry page on refresh.
    const responses = await Promise.all(
      entries.map(async (e) =>
        Promise.all([http(e.p, portal(id)), http(e.p, portal(id) + "/self")]),
      ),
    );
    const statuses = responses.flat().map((r) => r.status);
    check(
      "H.four-concurrent-readers",
      responses.every(
        ([info, self], i) =>
          info.status === 200 &&
          self.status === 200 &&
          info.json.permanent === true &&
          !Object.hasOwn(info.json, "syntheticAlias") &&
          hiddenBody(info.json) &&
          self.json.requestId === entries[i].request &&
          self.json.workflow === "PENDING" &&
          hiddenBody(self.json),
      ),
      { statuses },
    );
  }
  focus(p);
  await availability(p, id, "PAUSED", "B");
  await pageAt(p, id, "participant-management");
  setStep("B.management-table");
  const table = p.locator(".management-table");
  await visible(table);
  await soon(async () => (await table.locator("tbody tr").count()) === 4);
  check(
    "B.table-4",
    (
      await Promise.all(
        people.map((s) => table.getByText(s, { exact: true }).isVisible()),
      )
    ).every(Boolean),
  );
  return entries;
}

const admin = (id, suffix) => portal(id) + "/admin/" + suffix;
async function clickReply(p, trigger, path) {
  const [reply] = await Promise.all([waitR(p, path), trigger.click()]);
  if (!reply.ok()) {
    evidence.unexpectedStatus = reply.status();
    const r = await reply.json().catch(() => ({}));
    if (/^[A-Z_]{1,60}$/.test(r?.code)) evidence.reason = r.code;
    throw Error("non-success");
  }
  const intent = reply.request().postDataJSON();
  if (path.endsWith("/participation-cutovers")) {
    // The UI navigates immediately on success. Query the exact committed receipt after reload.
    await visible(p.locator(".roster-row"));
    const receipt = await http(p, path + "/" + intent.operationKey);
    assert.equal(receipt.status, 200);
    assert.equal(receipt.json.operationKey, intent.operationKey);
    return { data: receipt.json, intent };
  }
  return { data: await reply.json(), intent };
}
async function review(p, id, entries) {
  const table = p.locator(".management-table"),
    panel = p.locator(".management-panel");
  for (const [action, targets] of [
    ["REJECT", [3]],
    ["PREPARE", [0, 1, 2]],
  ]) {
    const tag = "B." + action;
    for (const n of targets) {
      setStep(tag + ".inspect-" + n);
      const row = table.locator("tbody tr").filter({ hasText: people[n] });
      await row.locator(".management-row-button").click();
      await visible(panel.getByText(people[n], { exact: true }));
      if (action === "PREPARE") {
        await panel
          .getByLabel("Proposed group")
          .selectOption({ label: parts[n === 0 ? 0 : 1] });
        await button(panel, "Close").click();
        await row.locator("input[type=checkbox]").check();
      }
    }
    setStep(tag + ".preview");
    const trigger =
      action === "PREPARE"
        ? button(p, "Preview preparation")
        : button(panel, "Preview decline");
    const { data: plan } = await clickReply(
      p,
      trigger,
      admin(id, "review-previews"),
    );
    const footer = p.locator(".management-dialog .management-preview-footer");
    const submit = footer.locator("button.button--primary");
    await visible(footer);
    check(
      tag + ".exact",
      plan.action === action &&
        plan.selectedCount === targets.length &&
        plan.included.length === targets.length &&
        targets.every((n) =>
          plan.included.some((i) => i.id === entries[n].request),
        ) &&
        plan.excluded.length === 0 &&
        (await submit.isDisabled()),
      { included: plan.included.length, excluded: plan.excluded.length },
    );
    await footer.locator("input[type=checkbox]").check();
    setStep(tag + ".decision");
    const { data: r, intent } = await clickReply(
      p,
      submit,
      admin(id, "review-batches"),
    );
    check(
      tag + ".decision",
      intent.token === plan.token &&
        r.outcome === "COMMITTED" &&
        r.effect.action === action &&
        r.effect.count === targets.length &&
        r.results.length === targets.length &&
        targets.every((n) =>
          r.results.some(
            (i) =>
              i.requestId === entries[n].request &&
              i.revision === 1 &&
              i.outcome === "APPLIED" &&
              i.action === action,
          ),
        ),
    );
    await footer.waitFor({ state: "hidden" });
  }
  const pending = await db.rows(
    "SELECT id,workflow,last_decision FROM public.portal_registration WHERE event_id=$1",
    [id],
  );
  const before = await db.one(
    "SELECT attendance_mode, (SELECT count(*)::int from public.portal_person where event_id=$1) people FROM public.portal_event_state WHERE event_id=$1",
    [id],
  );
  const current = (await http(p, api + id + "/seminar")).json;
  const manual = (current.view ?? current).program.groups
    .map((g) => g.expectedHeadcount)
    .sort();
  check(
    "B.ready-not-yet-confirmed",
    pending.length === 4 &&
      entries.every(({ request }, n) =>
        pending.some(
          (r) =>
            r.id === request &&
            (n === 3
              ? r.workflow === "CLOSED" && r.last_decision === "REJECTED"
              : r.workflow === "READY_FOR_CUTOVER"),
        ),
      ) &&
      before.attendance_mode === "MANUAL" &&
      before.people === 0 &&
      manual.join() === "2,3",
    {
      ready: pending.filter((r) => r.workflow === "READY_FOR_CUTOVER").length,
      manual,
    },
  );
}
async function decide(p, id, remove) {
  const tag = remove ? "E.remove" : "C.cutover",
    active = remove ? 2 : 3;
  setStep(tag + ".preview");
  const trigger = button(
    p,
    remove ? "Preview removal" : "Preview roster cutover",
  );
  const { data: v } = await clickReply(
    p,
    trigger,
    admin(id, remove ? "lifecycle-previews" : "participation-previews"),
  );
  const footer = p.locator(".roster-dialog .management-preview-footer");
  await visible(footer);
  const accept = button(footer, "Apply decision");
  const checks = footer.locator("input[type=checkbox]");
  const changes = v.counts
    .map((c) => [c.previous, c.proposed].join(">"))
    .sort();
  check(
    tag + ".native",
    v.acceptable &&
      v.active === active &&
      v.uniqueEdges === 2 * active &&
      v.blockers.length === 0 &&
      changes.join() === (remove ? "1>1,2>1" : "2>1,3>2") &&
      v.nativeOutcome === "constraints_satisfied" &&
      v.actualAttendance === "NOT_EVALUATED" &&
      v.inventoryOrReservationEffects === "NONE",
    {
      changes,
      active: v.active,
      edges: v.uniqueEdges,
      native: v.nativeOutcome,
    },
  );
  const expected = remove ? 1 : 2;
  check(
    tag + ".approval-required",
    (await checks.count()) === expected && (await accept.isDisabled()),
  );
  await checks.first().check();
  if (!remove) {
    check(tag + ".second-required", await accept.isDisabled());
    await checks.last().check();
  }
  setStep(tag + ".apply");
  const { data: r, intent } = await clickReply(
    p,
    accept,
    admin(id, remove ? "lifecycle-commands" : "participation-cutovers"),
  );
  check(
    tag + ".committed",
    intent.token === v.token &&
      r.outcome === "COMMITTED" &&
      r.effect.active === active &&
      r.effect.uniqueEdges === active * 2 &&
      (remove
        ? intent.approved &&
          r.effect.action === "REMOVE" &&
          r.effect.nativeState === "VALID"
        : intent.rosterCompleteAcknowledged &&
          intent.discrepanciesAcknowledged),
  );
  if (remove) await visible(p.locator(".roster > .management-result"));
  await visible(p.locator(".roster-row"));
}
async function projection(id) {
  const actor = await db.one(
    "SELECT user_id FROM public.event_member WHERE event_id=$1 AND access_role='ORGANIZER' AND active",
    [id],
  );
  const pool = await runtime(lab.target);
  try {
    const c = await pool.connect();
    try {
      // Established snapshot function locks the roster. Never commit or mutate the facts.
      await c.query("BEGIN");
      const fact = await lifecycleContext(c, id, actor.user_id).source();
      const derived = deriveAttendance(fact.portal, intakePolicy);
      assert.equal(derived.ok, true);
      return { native: fact.nativeGate.state, proj: derived.value };
    } finally {
      try {
        await c.query("ROLLBACK");
      } finally {
        c.release();
      }
    }
  } finally {
    await pool.end();
  }
}
async function proveRoster(p, id, entries, tag, total) {
  setStep(tag + ".durability");
  const after = total === 2;
  const state = await db.one(
    "SELECT attendance_mode, availability,discipline_key FROM public.portal_event_state WHERE event_id=$1",
    [id],
  );
  const rows = await db.rows(
    `SELECT r.id,r.workflow,r.last_decision,p.status,p.group_id,p.removal_reason
 FROM public.portal_registration r LEFT JOIN public.portal_person p ON p.event_id=r.event_id AND p.primary_request_id=r.id
 WHERE r.event_id=$1`,
    [id],
  );
  const { document: program, revision } = await db.one(
    "SELECT revision,document FROM public.seminar_program WHERE event_id=$1",
    [id],
  );
  const groups = program.groups.sort((a, b) => a.label.localeCompare(b.label));
  const counts = groups.map((g) => g.expectedHeadcount);
  const expected = [1, total - 1];
  const byRequest = entries.map((e) => rows.find((r) => r.id === e.request));
  check(
    tag + ".decisions",
    rows.length === 4 &&
      state.attendance_mode === "DERIVED" &&
      state.discipline_key === "aikido" &&
      state.availability === "PAUSED" &&
      byRequest.every(
        (r, n) =>
          r.workflow === "CLOSED" &&
          (n === 3
            ? r.last_decision === "REJECTED" && r.status === null
            : r.group_id === groups[n === 0 ? 0 : 1].id &&
              (after && n === 1
                ? r.last_decision === "REMOVED" &&
                  r.status === "REMOVED" &&
                  r.removal_reason ===
                    (recovery ? "ORGANIZER_REMOVAL" : "WITHDRAWAL")
                : r.status === "ACTIVE" && r.last_decision === "ACCEPTED")),
      ),
    {
      mode: state.attendance_mode,
      decisions: byRequest.map((r) => r.last_decision),
      statuses: byRequest.map((r) => r.status),
    },
  );
  const status = await http(p, admin(id, "lifecycle-state"));
  const s = status.json;
  check(
    tag + ".native-state",
    status.status === 200 &&
      s.state === "VALID" &&
      s.active === total &&
      s.programRevision === revision &&
      s.blockers.length === 0 &&
      s.publicationHolds.length === 0 &&
      counts.join() === expected.join() &&
      groups.every((g, i) =>
        s.counts.some((c) => c.groupId === g.id && c.count === expected[i]),
      ),
    {
      state: s.state,
      active: s.active,
      counts,
      revision,
      holds: s.publicationHolds?.length,
    },
  );
  setStep(tag + ".projection");
  const { native, proj } = await projection(id);
  const shared = program.sessions.find((t) => t.title === "Shared Jo");
  const jo = proj.equipmentRequirements.find(
    (r) => r.sessionId === shared.id && r.equipmentType === "jo",
  )?.requiredUnits;
  const sessions = ["North training", "South training", "Shared Jo"].map(
    (title) =>
      proj.sessionCounts.find(
        (c) =>
          c.sessionId === program.sessions.find((t) => t.title === title).id,
      )?.count,
  );
  const stock = program.equipmentPools[0].totalUnits,
    reserved = shared.equipment[0].quantity;
  const edges = new Set(proj.edges.map((e) => e.personId + "/" + e.sessionId))
    .size;
  check(
    tag + ".derived-shared-Jo",
    native === "VALID" &&
      jo === total &&
      stock === 5 &&
      reserved === 5 &&
      edges === total * 2 &&
      proj.edges.length === edges &&
      proj.actualAttendance === "NOT_EVALUATED" &&
      proj.inventoryOrReservationEffects === "NONE" &&
      sessions.join() === [...expected, total].join() &&
      groups.every((g, i) =>
        proj.groupCounts.some(
          (c) => c.groupId === g.id && c.count === expected[i],
        ),
      ),
    {
      native,
      counts,
      sessions,
      edges,
      jo,
      stock,
      reserved,
      attendance: proj.actualAttendance,
    },
  );
  await soon(
    async () =>
      (await p.locator(".roster-row .management-badge--ready").count()) ===
      total,
  );
  // An approved withdrawal is a declaration-less revision. The underlying four roots persist.
  const visibleRows = await p.locator(".roster-row").count();
  const visiblePeople = people.filter(
    (_, i) => !(after && !recovery && i === 1),
  );
  const all = await http(p, admin(id, "requests") + "?workflow=ALL");
  check(
    tag + ".visible-roster",
    visibleRows === visiblePeople.length &&
      all.json.rows.length === visibleRows &&
      visiblePeople.every((name) =>
        all.json.rows.some((r) => r.name === name),
      ) &&
      (await p
        .locator(".roster-row")
        .filter({ hasText: people[3] })
        .getByText("Declined", { exact: true })
        .isVisible()),
    { visibleRows, storedRoots: rows.length },
  );
  for (const [n, e] of entries.entries()) {
    const own = await http(e.p, portal(id) + "/self");
    const mine = own.json;
    const safe =
      own.status === 200 &&
      mine.requestId === e.request &&
      mine.lastDecision === byRequest[n].last_decision &&
      mine.workflow === "CLOSED" &&
      (n === 3
        ? !mine.participationStatus && mine.canResubmit
        : mine.participationStatus === "ACTIVE" && mine.acceptedRevision === 1);
    check(
      tag + ".private-status-" + n,
      after && n === 1 ? own.status === 401 : safe,
      {
        status: own.status,
        decision: mine.lastDecision,
        participation: mine.participationStatus,
      },
    );
  }
}
const personal = (id) => portal(id) + "/self/schedule";
const pub = (id, what) => admin(id, "publication-" + what);
async function head(id, tag, revision, epoch, state) {
  const stats = await db.one(
    `SELECT
 (SELECT count(*)::int FROM public.portal_publication WHERE event_id=$1) versions,
 (SELECT count(*)::int FROM public.portal_publication_head WHERE event_id=$1) heads,
 (SELECT count(*)::int FROM public.portal_control_command WHERE event_id=$1 AND operation_kind='PUBLICATION') receipts`,
    [id],
  );
  const heads = await db.rows(
    `SELECT h.state,h.epoch,h.revision,h.last_suspended_revision suspended,
 jsonb_array_length(p.approval#>'{content,assignments}') AS people,
 (SELECT sum(jsonb_array_length(a->'sessionIds'))::int FROM jsonb_array_elements(p.approval#>'{content,assignments}') a) edges
 FROM public.portal_publication_head h JOIN public.portal_publication p ON h.event_id=p.event_id AND h.version_id=p.id WHERE h.event_id=$1`,
    [id],
  );
  const h = heads[0],
    places = revision === 1 ? 3 : 2;
  check(
    tag + ".db",
    stats.versions === revision &&
      stats.receipts === epoch &&
      stats.heads === (revision ? 1 : 0) &&
      heads.length === stats.heads &&
      (!revision ||
        (h.state === state &&
          h.epoch === epoch &&
          h.revision === revision &&
          h.people === places &&
          h.edges === places * 2 &&
          h.suspended === (epoch >= 3 ? 2 : 0))),
    { ...stats, ...h },
  );
}
const hiddenBody = (value) =>
  !value.sessions &&
  !/North training|South training|Shared Jo|Synthetic coach|Test mat|Trainee|sessionIds|assignments|token|publicationId/.test(
    JSON.stringify(value),
  );
async function hidden(p, id, tag, state) {
  const { status, json, cache, referrer } = await http(p, personal(id));
  check(
    tag,
    status === (state === "DENIED" ? 401 : 200) &&
      (state === "DENIED" || json.state === state) &&
      hiddenBody(json) &&
      cache?.includes("no-store") &&
      referrer === "no-referrer",
    { status, state: json.state },
  );
}
async function boundaries(p, id, entries) {
  setStep("D.private-before-approval");
  const a = focus(entries[0].p);
  await a.reload();
  await visible(
    a
      .locator(".pub-personal .pub-notice")
      .filter({ hasText: "No schedule has been published yet." }),
  );
  check("D.empty-list", (await a.locator(".pub-list li").count()) === 0);
  for (const [n, { p: client }] of entries.entries())
    await hidden(
      client,
      id,
      "D.before-" + n,
      n === 3 ? "DENIED" : "NO_PUBLICATION",
    );
  // Access the public shell in a separate tab with the real organizer cookie.
  const visitor = await p.context().newPage();
  try {
    visitor.setDefaultTimeout(7500);
    await visitor.goto(origin + "/register/" + id);
    await visible(button(visitor, "I have a private code"));
    await hidden(
      visitor,
      id,
      "D.organizer-cannot-act-as-participant",
      "DENIED",
    );
  } finally {
    await visitor.close();
  }
  const outsider = await login(fixture[1]);
  setStep("D.unauthorized");
  await outsider.goto(origin + "/register/" + id);
  await visible(button(outsider, "I have a private code"));
  const path = admin(id, "requests");
  for (const [client, label, status] of [
    [a, "participant", 401],
    [outsider, "outsider", 403],
  ]) {
    const queue = await http(client, path);
    const detail = await http(client, path + "/" + entries[1].request);
    const preview = await http(client, pub(id, "previews"), "POST", {});
    const config = await http(client, admin(id, "config"));
    const controls = [queue, detail, preview, config];
    check(
      "D.denied-" + label,
      controls.every((c) => c.status === status && hiddenBody(c.json)),
      { statuses: controls.map((c) => c.status) },
    );
  }
  const header = await http(
    p,
    pub(id, "previews"),
    "POST",
    {},
    { "x-budograph-portal": "0" },
  );
  check(
    "D.csrf",
    header.status === 400 && header.json.code === "INVALID_INPUT",
    { status: header.status },
  );
  focus(p);
  return outsider;
}
// Release two identical real requests together. Neither response is simulated.
// Copy the command only after the actual review checkbox and publication click.
async function publishTwice(p, approval, path) {
  const endpoint = origin + path;
  let resolveBody, release;
  const arrived = new Promise((resolve) => {
    resolveBody = resolve;
  });
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  let count = 0;
  const both = async (route) => {
    const request = route.request();
    assert.equal(request.method(), "POST");
    if (++count === 1) {
      resolveBody(request.postDataJSON());
      await barrier;
    } else release();
    await route.continue();
  };
  await p.route(endpoint, both);
  const wait = setTimeout(() => {
    release();
    resolveBody(null);
  }, 6500);
  try {
    const simultaneous = arrived.then((body) => {
      assert(body);
      return http(p, path, "POST", body);
    });
    const [first, again] = await Promise.all([
      clickReply(p, approval, path),
      simultaneous,
    ]);
    assert.equal(count, 2);
    assert.equal(first.intent.confirmed, true);
    check(
      "D.same-approval-receipt",
      again.status === 200 &&
        again.json.outcome === "COMMITTED" &&
        again.json.effect.versionId === first.data.effect.versionId &&
        again.json.operationKey === first.intent.operationKey,
      { status: again.status, requests: count },
    );
    return first;
  } finally {
    clearTimeout(wait);
    release();
    await p.unroute(endpoint, both);
  }
}
async function publish(p, id, version, entries, outsider) {
  const tag = ["", "D.v1", "E.v2", "F.v3"][version],
    total = version === 1 ? 3 : 2;
  const epoch = version === 3 ? 4 : version;
  setStep(tag + ".preview");
  const { data: plan } = await clickReply(
    p,
    button(p, "Preview publication"),
    pub(id, "previews"),
  );
  const panel = p.locator(".pub-review");
  await visible(panel);
  const approval = button(p, "Publish v" + version);
  const counts = ["North training", "South training", "Shared Jo"].map(
    (t) => plan.sessions.find((s) => s.title === t)?.count,
  );
  const stats = await panel.locator(".pub-stats dd").allTextContents();
  check(
    tag + ".eligible",
    plan.nativeValidation === "VALID" &&
      plan.actualAttendance === "NOT_EVALUATED" &&
      plan.nextRevision === version &&
      plan.head.revision === version - 1 &&
      plan.head.epoch === epoch - 1 &&
      plan.head.state ===
        (version === 3 ? "SUSPENDED" : version === 1 ? "NONE" : "ACTIVE") &&
      plan.timeZone === "Europe/Sofia" &&
      plan.sessions.length === 3 &&
      plan.participants === total &&
      plan.edges === 2 * total &&
      counts.join() === [1, total - 1, total].join() &&
      stats.join() === [total, total * 2, 3].join() &&
      (await approval.isDisabled()) &&
      (await panel.locator(".pub-list li").count()) === 3,
    { counts, stats, head: plan.head.state, validation: plan.nativeValidation },
  );
  if (version === 1) {
    const attempt = {
      operationKey: randomUUID(),
      action: "PUBLISH",
      confirmed: true,
      token: plan.token,
    };
    for (const [client, label, status] of [
      [entries[0].p, "participant", 401],
      [outsider, "outsider", 403],
    ]) {
      const result = await http(client, pub(id, "commands"), "POST", attempt);
      check(
        "D.cannot-publish-" + label,
        result.status === status && hiddenBody(result.json),
        { status: result.status },
      );
    }
    const no = await http(p, pub(id, "commands"), "POST", {
      ...attempt,
      confirmed: false,
    });
    check(
      "D.unsigned-intent",
      no.status === 409 && no.json.code === "EXPLICIT_APPROVAL_REQUIRED",
      { status: no.status },
    );
    await hidden(entries[0].p, id, "D.preview-not-published", "NO_PUBLICATION");
  }
  if (version === 3)
    await hidden(entries[0].p, id, "F.preview-still-withheld", "SUSPENDED");
  await head(id, tag + ".preview", version - 1, epoch - 1, plan.head.state);
  setStep(tag + ".approve");
  await p.locator(".pub-check input").check();
  const { intent, data: r } = await (version === 1 ? publishTwice : clickReply)(
    p,
    approval,
    pub(id, "commands"),
  );
  check(
    tag + ".approved",
    intent.token === plan.token &&
      intent.confirmed &&
      intent.action === "PUBLISH" &&
      r.outcome === "COMMITTED" &&
      r.effect.action === "PUBLISH" &&
      r.effect.revision === version &&
      r.effect.state === "ACTIVE" &&
      r.effect.epoch === epoch,
  );
  await visible(p.getByText("Current version v" + version, { exact: false }));
  await head(id, tag, version, epoch, "ACTIVE");
}
async function ownSchedule(
  id,
  entries,
  n,
  version,
  tag,
  state = "ACTIVE",
  reload = true,
) {
  const p = focus(entries[n].p);
  setStep(tag + ".schedule-" + n);
  if (reload) await p.reload();
  else await button(p, "Refresh schedule").click();
  const pane = p.locator(".pub-personal");
  await visible(pane.getByText("v" + version, { exact: true }));
  const titles = pane.locator(".pub-list li > div > strong");
  await soon(async () => (await titles.count()) === 2);
  const display = await titles.allTextContents();
  const { status, json, referrer, cache } = await http(p, personal(id));
  const shown = [n === 0 ? "North training" : "South training", "Shared Jo"];
  const payload = JSON.stringify(json);
  const plaintext = await pane.innerText();
  const wrong = n === 0 ? "South training" : "North training";
  const keys = [
    ...people,
    ...entries.flatMap((x) => [x.request, x.code]),
    wrong,
    "approvedIds",
    "assignment",
    "sessionIds",
    "accessEpoch",
    "digest",
    "previewToken",
    "participantId",
    "personId",
  ];
  check(
    step,
    status === 200 &&
      json.state === state &&
      json.revision === version &&
      json.timeZone === "Europe/Sofia" &&
      display.join() === shown.join() &&
      json.sessions?.map((t) => t.title).join() === shown.join() &&
      json.sessions.every((s) => s.room === "Test mat") &&
      cache?.includes("no-store") &&
      referrer === "no-referrer" &&
      keys.every((k) => !payload.includes(k) && !plaintext.includes(k)) &&
      (await p.evaluate(
        () =>
          ![localStorage, sessionStorage].some((s) =>
            /North training|South training|Shared Jo|Trainee/.test(
              JSON.stringify(s),
            ),
          ),
      )),
    { version: json.revision, state: json.state, display, cache, referrer },
  );
}
async function firstPublication(p, id, entries) {
  const outsider = await boundaries(p, id, entries);
  await publish(p, id, 1, entries, outsider);
  for (const n of [0, 1, 2]) await ownSchedule(id, entries, n, 1, "D");
  const a = entries[0].p;
  const restricted = await http(
    a,
    personal(id) + "?requestId=" + entries[1].request,
  );
  const foreign = await http(
    a,
    portal(id) + "/self?requestId=" + entries[1].request,
  );
  check(
    "D.no-participant-selector",
    [foreign, restricted].every(
      (r) =>
        r.status === 400 &&
        r.json.code === "INVALID_INPUT" &&
        hiddenBody(r.json),
    ),
    { statuses: [foreign.status, restricted.status] },
  );
  await hidden(entries[3].p, id, "D.rejected-cannot-view", "DENIED");
  await hidden(outsider, id, "D.unrelated-cannot-view", "DENIED");
  focus(p);
  return outsider;
}
async function exchange(url, id, code, tag, expected = 401) {
  const p = focus(await tab(390));
  setStep("G.code." + tag);
  await p.goto(url);
  await button(p, "I have a private code").click();
  setStep("G.code." + tag);
  await p.locator("#portal-enter-code").fill(code);
  const [r] = await Promise.all([
    waitR(p, portal(id) + "/access/exchange"),
    button(p, "Open my request").click(),
  ]);
  const data = await r.json();
  const cookie = (await p.context().cookies()).find(
    (c) => c.name === "__Host-bg_portal",
  );
  check(
    step,
    r.status() === expected &&
      (expected === 200
        ? cookie?.httpOnly &&
          cookie.secure &&
          cookie.sameSite === "Strict" &&
          cookie.value !== code
        : !cookie && data.code === "ACCESS_UNAVAILABLE" && hiddenBody(data)) &&
      p.url() === url &&
      !JSON.stringify(data).includes(code),
    { status: r.status() },
  );
  return { p, r: data };
}
async function removal(p, id, entries, url) {
  setStep("E.lifecycle");
  const row = p.locator(".roster-row").filter({ hasText: people[1] });
  await row.click();
  await decide(p, id, true);
  await proveRoster(p, id, entries, "E", 2);
  const user = entries[1];
  const access = await db.one(
    "SELECT count(*)::int keys,count(*) filter (where revoked_at IS NOT NULL)::int revoked from public.portal_access where event_id=$1 and request_id=$2",
    [id, user.request],
  );
  check(
    "E.revoked-code-and-session",
    access.revoked === 2 && access.keys === 2,
    access,
  );
  await hidden(user.p, id, "E.denied-after-removal", "DENIED");
  setStep("E.removal-UI");
  focus(user.p);
  await button(user.p, "Refresh schedule").click();
  await visible(user.p.getByText("Access lost.", { exact: false }));
  check(
    "E.old-schedule-cleared",
    (await user.p.locator(".pub-list li").count()) === 0 &&
      !/South training|Shared Jo/.test(
        await user.p.locator("body").innerText(),
      ),
  );
  if (!recovery) await exchange(url, id, user.code, "revoked");
  await ownSchedule(id, entries, 0, 1, "E.unaffected", "UNAFFECTED", false);
  await head(id, "E.no-auto-republication", 1, 1, "ACTIVE");
  focus(p);
  setStep("E.revalidate");
  await button(p, "Refresh state").click();
  await visible(
    p.locator(".pub-notice").filter({ hasText: "Details have changed." }),
  );
  const state = await http(p, pub(id, "state"));
  check(
    "E.fresh-approval-needed",
    state.status === 200 &&
      state.json.status === "STALE" &&
      state.json.head.revision === 1,
  );
  await publish(p, id, 2, entries);
  for (const n of [0, 2]) await ownSchedule(id, entries, n, 2, "E");
  await hidden(user.p, id, "E.still-denied-v2", "DENIED");
}
async function suspension(p, id, entries) {
  setStep("F.suspension");
  focus(p);
  await button(p, "Suspend schedules").click();
  const checkbox = p.locator(".pub-check input");
  const confirm = button(p, "Suspend now v2");
  check(
    "F.no-suspension-without-reason",
    (await checkbox.isDisabled()) && (await confirm.isDisabled()),
  );
  await choose(p, "publication-suspend-reason", "Safety");
  check("F.no-suspension-without-consent", await confirm.isDisabled());
  await checkbox.check();
  setStep("F.suspend-v2");
  const { data: r, intent } = await clickReply(p, confirm, pub(id, "commands"));
  check(
    "F.suspended",
    intent.confirmed &&
      intent.reason === "SAFETY" &&
      r.outcome === "COMMITTED" &&
      r.effect.action === "SUSPEND" &&
      r.effect.state === "SUSPENDED" &&
      r.effect.revision === 2 &&
      r.effect.epoch === 3,
  );
  await visible(p.getByText("Schedules suspended.", { exact: false }));
  await head(id, "F.off", 2, 3, "SUSPENDED");
  for (const n of [0, 2]) {
    const page = focus(entries[n].p);
    await hidden(page, id, "F.suspended-" + n, "SUSPENDED");
    if (n === 0) await button(page, "Refresh schedule").click();
    else await page.reload();
    await visible(
      page.getByText("The organizer has suspended the schedule.", {
        exact: false,
      }),
    );
    check(
      "F.hidden-" + n,
      (await page.locator(".pub-list li").count()) === 0 &&
        !/North training|South training|Shared Jo|Test mat/.test(
          await page.locator("body").innerText(),
        ),
    );
  }
  focus(p);
  await publish(p, id, 3, entries);
  for (const n of [0, 2]) await ownSchedule(id, entries, n, 3, "F");
  for (const n of [1, 3])
    await hidden(entries[n].p, id, "F.excluded-" + n, "DENIED");
}
async function restart(p, id, entries) {
  setStep("G.restart");
  const previous = await accountCounts();
  const before = await db.one(
    "SELECT version_id,epoch,revision FROM public.portal_publication_head WHERE event_id=$1",
    [id],
  );
  await stopServer();
  await startServer();
  focus(p);
  await p.reload();
  await visible(p.locator(".roster-row"));
  await visible(p.getByText("Current version v3", { exact: false }));
  await head(id, "G.restart", 3, 4, "ACTIVE");
  await proveRoster(p, id, entries, "G.restart", 2);
  for (const n of [0, 2]) await ownSchedule(id, entries, n, 3, "G.refresh");
  await hidden(entries[1].p, id, "G.persisted-revocation", "DENIED");
  const after = await db.one(
    "SELECT version_id,epoch,revision FROM public.portal_publication_head WHERE event_id=$1",
    [id],
  );
  const next = await accountCounts();
  check(
    "G.restart-no-reseed",
    before.version_id === after.version_id &&
      evidence.servers.length === 2 &&
      JSON.stringify(previous) === JSON.stringify(next),
    { previous, next },
  );
}
async function expiry(p, primary, entries) {
  focus(p);
  const id = await newEvent(p, "secondary", day(28));
  check("G.new-independent-event", id !== primary);
  await setProgram(p, id, false);
  const url = await settings(p, id, false);
  setStep("G.independent");
  const main = await http(p, admin(primary, "config"));
  const second = await http(p, admin(id, "config"));
  check(
    "G.per-event",
    main.json.state.config.availability === "PAUSED" &&
      second.json.state.config.availability === "OPEN",
  );
  const empty = focus(await tab());
  await empty.goto(url);
  const [r] = await Promise.all([
    waitR(empty, portal(id) + "/access/start"),
    button(empty, "Start a request").click(),
  ]);
  const code = await empty.locator("#portal-private-code").inputValue();
  const draft = await r.json();
  check(
    "G.unsubmitted-only",
    r.status() === 201 &&
      draft.workflow === "DRAFT" &&
      code === draft.privateCode,
  );
  const restored = await exchange(url, id, code, "valid", 200);
  const same = await http(restored.p, portal(id) + "/self");
  check(
    "G.valid-same-draft",
    same.status === 200 &&
      same.json.requestId === draft.requestId &&
      restored.r.requestId === draft.requestId &&
      same.json.workflow === "DRAFT",
  );
  const other = await http(entries[0].p, portal(id) + "/self");
  check("G.foreign-cookie", other.status === 401 && hiddenBody(other.json), {
    status: other.status,
  });
  await exchange(url, id, randomBytes(32).toString("base64url"), "invalid");
  await exchange(url, id, entries[0].code, "other-event");
  const before = await db.one(
    `SELECT count(*)::int keys,bool_and(expires_at>now() and revoked_at IS NULL) live
 from public.portal_access where event_id=$1`,
    [id],
  );
  check("G.pre-expiry", before.keys === 3 && before.live, before);
  focus(p);
  setStep("G.edit-date");
  await pageAt(p, id, "edit");
  const past = day(-14);
  for (const k of ["startDate", "endDate"])
    await p.locator("#event-" + k).fill(past);
  const [response] = await Promise.all([
    waitR(p, api + id, "PATCH"),
    p.locator(".event-form button[type=submit]").click(),
  ]);
  check("G.date-guard-with-program", response.status() === 409, {
    status: response.status(),
  });
  // As required by 0018, release the synthetic time windows using normal
  // organizer commands before moving the event deadline. Keep the roster.
  for (const kind of ["sessions", "instructors", "zones"]) {
    const query = (await http(p, api + id + "/seminar")).json;
    const { program, revision } = query.view ?? query;
    const removed = await http(
      p,
      api + id + "/seminar/entities/" + kind + "/" + program[kind][0].id,
      "DELETE",
      { expectedRevision: revision },
    );
    check("G.release-time-window." + kind, removed.status === 200, {
      status: removed.status,
    });
  }
  await p.reload();
  for (const k of ["startDate", "endDate"])
    await p.locator("#event-" + k).fill(past);
  const [changed] = await Promise.all([
    waitR(p, api + id, "PATCH"),
    p.locator(".event-form button[type=submit]").click(),
  ]);
  check("G.date-changed", changed.ok(), { status: changed.status() });
  const expired = await db.one(
    `SELECT count(*)::int keys,bool_and(expires_at<=clock_timestamp() AND revoked_at IS NULL) expired,
 count(*) filter(where kind='CODE')::int codes FROM public.portal_access where event_id=$1`,
    [id],
  );
  check(
    "G.real-event-deadline",
    expired.keys === 3 && expired.codes === 1 && expired.expired,
    expired,
  );
  await exchange(url, id, code, "expired");
  const wasActive = await http(restored.p, portal(id) + "/self");
  check("G.past-session-denied", wasActive.status === 401, {
    status: wasActive.status,
  });
  await head(id, "G.secondary-no-publication", 0, 0, "NONE");
  await ownSchedule(primary, entries, 0, 3, "G.unchanged");
}
async function manualRefusal(p, id, label = "C") {
  setStep(label + ".forbid-manual");
  const data = await http(p, api + id + "/seminar");
  const { revision, program } = data.json.view ?? data.json;
  const { id: group } = program.groups.find((g) => g.label === "Group A");
  await pageAt(p, id, "seminar-operations");
  await button(p.locator(".ps-tabs"), "People and groups").click();
  await p.locator(".ps-card").filter({ hasText: "Group A" }).click();
  const input = p.locator("#ps-expectedHeadcount");
  check(label + ".current-derived", (await input.inputValue()) === "1");
  await input.fill("2");
  const [refusal] = await Promise.all([
    waitR(p, api + id + "/seminar/entities/groups/" + group, "PUT"),
    p.locator(".sheet-actions button[type=submit]").click(),
  ]);
  const r = { status: refusal.status(), json: await refusal.json() };
  const now = await db.one(
    "SELECT revision,document FROM public.seminar_program WHERE event_id=$1",
    [id],
  );
  check(
    label + ".manual-no-write",
    now.revision === revision &&
      now.document.groups.find((g) => g.id === group).expectedHeadcount === 1,
    { before: revision, after: now.revision, status: r.status },
  );
  check(
    label + ".manual-denied",
    r.status === 409 && r.json.code === "DERIVED_WRITER_BLOCKED",
    { status: r.status, code: r.json.code },
  );
  await visible(
    p
      .locator("form [role=alert]")
      .filter({ hasText: "The confirmed roster controls this group." }),
  );
  if (label === "C") {
    await pageAt(p, id, "participant-management");
    await visible(p.locator(".roster-row"));
  }
}
async function withdrawal(p, id, entries) {
  setStep("E.withdrawal");
  const b = focus(entries[1].p);
  await button(b, "Request withdrawal").click();
  const { data: request } = await clickReply(
    b,
    button(b, "Send withdrawal"),
    portal(id) + "/changes",
  );
  check(
    "E.request-withdrawal",
    request.workflow === "PENDING" &&
      request.revision === 2 &&
      !request.replayed,
  );
  await visible(b.getByText("Withdrawal requested.", { exact: false }));
  await visible(
    b.getByText("Your withdrawal awaits a decision.", { exact: false }),
  );
  await hidden(b, id, "E.held-schedule", "WITHDRAWAL_PENDING");
  check("E.hidden-pending", (await b.locator(".pub-list li").count()) === 0);
  focus(p);
  await p.reload();
  await visible(
    p
      .locator(".roster-row")
      .filter({ hasText: people[1] })
      .getByText("Withdrawal", { exact: true }),
  );
  const lock = await http(p, admin(id, "lifecycle-state"));
  const preview = await http(p, pub(id, "previews"), "POST", {});
  check(
    "E.hold-blocks-publication",
    lock.json.active === 3 &&
      lock.json.publicationHolds.join() === "PENDING_WITHDRAWAL" &&
      preview.status === 409 &&
      preview.json.code === "PUBLICATION_BLOCKED" &&
      (await button(p, "Preview publication").isDisabled()),
    {
      status: preview.status,
      reason: preview.json.code,
      active: lock.json.active,
      holds: lock.json.publicationHolds,
    },
  );
  await head(id, "E.pending", 1, 1, "ACTIVE");
}
// Separate the unsolicited side-effect assertion from this explicit, local-only
// role test. No SMTP provider. The synthetic invite stays in browser memory.
async function roleMatrix(owner, outsider, id) {
  setStep("G.role-boundaries");
  const guest = focus(await tab());
  await guest.goto(origin + "/register/" + id);
  const deny = async (client, tag, status) => {
    const list = await http(client, admin(id, "requests"));
    const publication = await http(client, pub(id, "previews"), "POST", {});
    const config = await http(client, admin(id, "config"));
    const checks = [list, publication, config];
    check(
      "G." + tag,
      checks.every((r) => r.status === status && hiddenBody(r.json)),
      { statuses: checks.map((r) => r.status) },
    );
  };
  await deny(guest, "guest", 401);
  focus(outsider);
  const other = await newEvent(outsider, "other-organizer", day(32));
  check("G.distinct-operator", other !== id);
  await deny(outsider, "organizer-of-other-event", 403);
  if (hosted) return;
  const result = await http(owner, api + id + "/invitations", "POST", {
    email: fixture[1].email,
  });
  check(
    "G.fixture-invitation",
    result.status === 201 &&
      result.json.delivery === "development_link" &&
      /^\/invite\/[a-zA-Z0-9_-]+$/.test(result.json.developmentInvitePath),
    { status: result.status },
  );
  const accepted = await http(
    outsider,
    "/api/invitations/" +
      result.json.developmentInvitePath.split("/").pop() +
      "/accept",
    "POST",
    {},
  );
  const roles = await db.one(
    `SELECT count(*)::int members, bool_and(access_role='MEMBER') plain FROM public.event_member m
 WHERE event_id=$1 AND active AND user_id in (SELECT user_id FROM public.event_member WHERE event_id=$2 and active and access_role='ORGANIZER')`,
    [id, other],
  );
  check(
    "G.member-fixture",
    accepted.status === 200 && roles.members === 1 && roles.plain,
    { status: accepted.status },
  );
  await deny(outsider, "ordinary-member", 403);
  const counts = await accountCounts();
  check(
    "G.only-explicit-invitation",
    counts.users === 2 &&
      counts.accounts === 2 &&
      counts.invitations === 1 &&
      counts.mails === 0 &&
      counts.members === 4,
    counts,
  );
  await head(id, "G.no-role-leak", 3, 4, "ACTIVE");
}
async function reenter(id, url, entries) {
  setStep("B.recovery");
  const first = entries[0];
  const initial = focus(first.p);
  const { data: loggedOut } = await clickReply(
    initial,
    button(initial, "Log out of this device"),
    portal(id) + "/access/logout",
  );
  const denied = await http(initial, portal(id) + "/self");
  check(
    "B.logout-clears",
    loggedOut.loggedOut &&
      denied.status === 401 &&
      !(await initial.context().cookies()).some(
        (c) => c.name === "__Host-bg_portal",
      ),
  );
  const back = await exchange(url, id, first.code, "returning", 200);
  const mine = await http(back.p, portal(id) + "/self");
  await visible(
    back.p.getByText("Submitted, awaiting review", { exact: true }),
  );
  const durable = await db.one(
    `SELECT
 (SELECT count(*)::int from public.portal_registration where event_id=$1) roots,
 (SELECT count(*)::int from public.portal_access where event_id=$1 and kind='CODE') codes,
 (SELECT count(*)::int from public.portal_access where event_id=$1 and kind='SESSION' and revoked_at IS NULL) active,
 (SELECT count(*)::int from public.portal_access where event_id=$1 and kind='SESSION' and revoked_at IS NOT NULL) ended`,
    [id],
  );
  check(
    "B.same-request-after-code",
    back.r.requestId === first.request &&
      mine.json.requestId === first.request &&
      mine.json.latestRevision === 1 &&
      durable.roots === 4 &&
      durable.codes === 4 &&
      durable.active === 4 &&
      durable.ended === 1,
    durable,
  );
  first.p = back.p;
  // Verify the exact real limit. Never rotate addresses or modify rate data.
  const limited = await http(initial, portal(id) + "/access/exchange", "POST", {
    code: randomBytes(32).toString("base64url"),
  });
  const rate = await db.one(
    "SELECT cardinality(samples) n, ceil(extract(epoch FROM samples[1]+interval '15 minutes'))::bigint deadline FROM budograph_private.portal_rate_window WHERE scope='START15'",
  );
  check(
    "B.shared-limit",
    limited.status === 429 &&
      limited.json.code === "RATE_LIMITED" &&
      rate.n === 5,
    { status: limited.status, samples: rate.n },
  );
  return Number(rate.deadline) * 1000;
}
async function normalWindow(deadline, id, url, entries) {
  setStep("G.real-rate-window");
  // The secondary expiry case also consumes 5 slots, on a later clock.
  // The primary deadline was observed before any secondary event existed.
  // Bind the read-only witness to that exact row without exporting a network key.
  const scopes = async () =>
    db.one(
      `SELECT count(*)::int AS windows,
      count(*) FILTER(WHERE deadline=$1 AND n=5)::int AS first_window,
      count(*) FILTER(WHERE deadline>$1 AND n=5)::int AS later_window,
      count(*) FILTER(WHERE deadline=$1 AND within_limit)::int AS first_active,
      count(*) FILTER(WHERE deadline>$1 AND within_limit)::int AS later_active
    FROM (
      SELECT cardinality(samples) AS n,
        ceil(extract(epoch FROM samples[1]+interval '15 minutes'))::bigint AS deadline,
        samples[1]+interval '15 minutes'>clock_timestamp() AS within_limit
      FROM budograph_private.portal_rate_window WHERE scope='START15'
    ) AS measured`,
      [deadline / 1000],
    );
  const before = await scopes();
  check(
    "G.independent-limits",
    before.windows === 2 &&
      before.first_window === 1 &&
      before.later_window === 1 &&
      before.first_active === 1 &&
      before.later_active === 1,
    before,
  );
  const wait = deadline - Date.now() + 1200;
  assert(Number.isSafeInteger(wait) && wait > 0 && wait < 905000);
  const start = performance.now();
  // One bounded timer only. Keep the approved browser sessions and database.
  await new Promise((resolve) => setTimeout(resolve, wait));
  const elapsed = Math.round(performance.now() - start);
  const remaining = await scopes();
  check(
    "G.real-window-elapsed",
    elapsed >= wait - 50 &&
      remaining.windows === 2 &&
      remaining.first_window === 1 &&
      remaining.later_window === 1 &&
      remaining.first_active === 0,
    { waitMs: wait, elapsedMs: elapsed, ...remaining },
  );
  await exchange(url, id, entries[1].code, "revoked");
  await ownSchedule(id, entries, 0, 3, "G.returning");
  await head(id, "G.after-window", 3, 4, "ACTIVE");
}
async function lostClose(owner, id) {
  const path = admin(id, "availability");
  setStep("H.disconnect");
  const remote = await owner.context().newCDPSession(owner);
  let count = 0,
    status,
    key;
  try {
    // Drop the genuine server response only after the backend has committed.
    // No HTTP result is fabricated and the original command must not be retried.
    remote.on("Fetch.requestPaused", async (message) => {
      const { requestId, request, responseStatusCode } = message;
      if (request.method !== "POST")
        return remote.send("Fetch.continueRequest", { requestId });
      count++;
      key = JSON.parse(request.postData).operationKey;
      status = responseStatusCode;
      await remote.send("Fetch.failRequest", {
        requestId,
        errorReason: "ConnectionClosed",
      });
    });
    await remote.send("Fetch.enable", {
      patterns: [{ urlPattern: origin + path, requestStage: "Response" }],
    });
    await button(owner, "Close registration").click();
    await soon(
      async () =>
        count === 1 &&
        (await button(owner, "Check original operation").isEnabled()),
    );
    check(
      "H.ambiguous-outcome",
      count === 1 && status === 200 && Boolean(key),
      { count, status },
    );
  } finally {
    await remote.detach();
  }
  const receipt = waitR(owner, portal(id) + "/operations/" + key, "GET");
  await button(owner, "Check original operation").click();
  const result = await receipt;
  await visible(owner.locator(".portal-status-badge--closed"));
  const body = await result.json();
  check(
    "H.emergency-resolution",
    result.ok() &&
      body.outcome === "COMMITTED" &&
      (await owner.locator("#portal-public-link").count()) === 0 &&
      (await owner.locator(".pilot-access").count()) === 0,
  );
}

async function hostedJourneyEnd(owner, id, entries, outsider, url) {
  setStep("H.return");
  const back = await exchange(url, id, entries[0].code, "same-version", 200);
  check(
    "H.return-original-without-invite",
    back.r.requestId === entries[0].request &&
      !(await back.p.locator(".pilot-access,#pilot-pass").count()) &&
      (
        await db.one(
          "SELECT count(*)::int n FROM public.portal_registration WHERE event_id=$1",
          [id],
        )
      ).n === 4,
  );
  entries[0].p = back.p;
  await ownSchedule(id, entries, 0, 3, "H.return");
  await expiry(owner, id, entries);
  await roleMatrix(owner, outsider, id);
  const c = await accountCounts();
  check(
    "H.no-registration-or-side-effects",
    c.users === 2 &&
      c.accounts === 2 &&
      c.sessions === 2 &&
      !c.invitations &&
      !c.mails,
    c,
  );
  focus(owner);
  await pageAt(owner, id, "participant-portal");
  await visible(button(owner, "Close registration"));
  const writes = [];
  for (let i = 0; i < 11; i++) {
    const r = await http(owner, pub(id, "commands"), "POST", {
      action: "PUBLISH",
      confirmed: false,
      operationKey: randomUUID(),
      token: "not-an-approval",
    });
    writes.push(r.status);
    if (r.status === 429) {
      assert(r.retry >= 1 && r.retry <= 900);
      break;
    }
    assert.equal(r.json.code, "EXPLICIT_APPROVAL_REQUIRED");
  }
  check(
    "H.review-budget",
    writes.at(-1) === 429 && writes.slice(0, -1).every((v) => v === 409),
    { writes },
  );
  await lostClose(owner, id);
  const restricted = await http(entries[0].p, portal(id));
  check(
    "H.closed-private-only",
    restricted.status === 200 &&
      !restricted.json.canStart &&
      restricted.json.availability === "CLOSED" &&
      !restricted.json.eventName &&
      !restricted.json.groups &&
      (await http(entries[0].p, portal(id) + "/self")).status === 200,
  );
  const closedReturn = await exchange(url, id, entries[0].code, "closed", 200);
  check(
    "H.closed-original-code",
    closedReturn.r.requestId === entries[0].request &&
      !(await button(closedReturn.p, "Start a request").count()),
  );
  await closedReturn.p.context().close();
  const blocked = await http(owner, admin(id, "availability"), "POST", {
    expectedConfigVersion: restricted.json.configVersion,
    availability: "OPEN",
    noticeApproved: true,
    operationKey: randomUUID(),
  });
  check(
    "H.active-needs-suspension-before-reopen",
    blocked.status === 409 && blocked.json.code === "SUSPEND_BEFORE_REOPEN",
    { status: blocked.status },
  );
  const current = (await http(owner, pub(id, "state"))).json.head;
  const stopped = await http(owner, pub(id, "commands"), "POST", {
    action: "SUSPEND",
    confirmed: true,
    operationKey: randomUUID(),
    versionId: current.versionId,
    epoch: current.epoch,
    revision: current.revision,
    reason: "EMERGENCY",
  });
  check(
    "H.emergency-suspend-with-full-ordinary-quota",
    stopped.status === 200 &&
      stopped.json.outcome === "COMMITTED" &&
      stopped.json.effect.state === "SUSPENDED",
    { status: stopped.status },
  );
  await hidden(entries[0].p, id, "H.after-suspend", "SUSPENDED");
  await availability(owner, id, "OPEN", "H.reopen");
  await hidden(entries[0].p, id, "H.no-auto-publication", "SUSPENDED");
  setStep("H.correction");
  const page = focus(entries[0].p);
  await page.reload();
  await button(page, "Request correction").click();
  await page.locator("#portal-name").fill("Revised synthetic adult");
  await choose(page, "portal-club", club[0]);
  await page.locator("#portal-adult").check();
  const changed = waitR(page, portal(id) + "/changes");
  await button(page, "Send correction").click();
  const correction = await changed;
  const readBack = await http(page, portal(id) + "/self");
  check(
    "H.correction-pending-no-auto-approval",
    correction.status() === 201 &&
      readBack.json.pendingRevision === 2 &&
      readBack.json.acceptedRevision === 1 &&
      readBack.json.participationStatus === "ACTIVE",
    {
      status: correction.status(),
      pending: readBack.json.pendingRevision,
      accepted: readBack.json.acceptedRevision,
    },
  );
  const logout = await http(owner, "/api/auth/sign-out", "POST", {});
  const role = await http(owner, admin(id, "config"));
  const visibleEvent = await http(entries[0].p, portal(id));
  check(
    "H.organizer-logout-independent",
    logout.status === 200 &&
      role.status === 401 &&
      visibleEvent.status === 200 &&
      visibleEvent.json.canStart === true &&
      (await http(entries[0].p, portal(id) + "/self")).json.requestId ===
        entries[0].request,
  );
  await stopServer();
  off = true;
  await startServer();
  const status = await Promise.all(
    [portal(id), portal(id) + "/self", personal(id), admin(id, "config")].map(
      (path) => http(entries[0].p, path),
    ),
  );
  check(
    "H.emergency-off",
    status.every((x) => x.status === 404 && hiddenBody(x.json)) &&
      (await http(outsider, "/api/events")).status === 200 &&
      (await http(outsider, "/api/health/ready")).status === 200,
    { statuses: status.map((x) => x.status) },
  );
  await stopServer();
  off = false;
  await startServer();
  await hidden(entries[0].p, id, "H.restored-still-suspended", "SUSPENDED");
  check(
    "H.ordinary-restart-without-issuer",
    (await http(entries[0].p, portal(id))).json.canStart &&
      (await http(entries[0].p, portal(id) + "/self")).status === 200,
  );
}
async function seamless() {
  const p = await login(fixture[0]);
  const id = await newEvent(p, "primary", day(21));
  await setProgram(p, id, false);
  setStep("U.baseline");
  const tasksUrl = api + id + "/tasks";
  const created = await http(p, tasksUrl, "POST", {
    title: "Synthetic arrival checklist",
    category: "Venue",
    context: "Synthetic rehearsal",
    deadline: day(17),
    deadlineTime: null,
    reminderOffsets: [],
    priority: "important",
  });
  const taskSnapshot = await http(p, tasksUrl);
  check(
    "U.ph02-real-task",
    created.status === 201 &&
      taskSnapshot.status === 200 &&
      taskSnapshot.json.tasks.length === 1 &&
      taskSnapshot.json.tasks[0].id === created.json.task.id,
    { created: created.status, read: taskSnapshot.status },
  );
  const path = portal(id);
  const old = await http(p, path + "/admin/config");
  const dbStamp = async () =>
    db.one(
      `SELECT e.version AS event_version, p.revision AS program_revision,
    encode(sha256(convert_to(p.document::text,'UTF8')),'hex') AS program_digest,
    (SELECT count(*)::int FROM public.portal_event_state WHERE event_id=e.id) configurations,
    (SELECT count(*)::int FROM public.portal_registration WHERE event_id=e.id AND workflow='PENDING') pending,
    (SELECT count(*)::int FROM public.portal_access WHERE event_id=e.id AND revoked_at IS NULL) credentials,
    (SELECT count(*)::int FROM public.schema_migrations) migrations,
    (SELECT count(*)::int FROM public.event_member WHERE event_id=e.id AND active AND access_role='ORGANIZER') organizers,
    (SELECT count(*)::int FROM public.task WHERE event_id=e.id) tasks
    FROM public.event e JOIN public.seminar_program p ON p.event_id=e.id WHERE e.id=$1`,
      [id],
    );
  const sessions = async () =>
    db.one(`SELECT count(*)::int AS connections,
      (SELECT rolconnlimit::int FROM pg_roles WHERE rolname='budograph_runtime') AS maximum
    FROM pg_stat_activity WHERE usename='budograph_runtime' AND datname=current_database()`);
  const before = await dbStamp(),
    accounts = await accountCounts();
  check(
    "U.ph02-real-setup",
    evidence.servers[0].baseline &&
      old.status === 404 &&
      before.migrations === 25 &&
      before.tasks === 1 &&
      before.organizers === 1 &&
      !before.configurations &&
      accounts.users === 2 &&
      accounts.sessions === 1 &&
      accounts.mails === 0,
    before,
  );
  await p.goto(origin + "/events");
  await visible(
    p.locator("body").getByText("Journey primary", { exact: false }),
  );
  setStep("U.real-legacy-window");
  const reference = await http(p, path + "/window", "POST", {
    acknowledgeSynthetic: true,
  });
  check(
    "U.reference",
    reference.status === 200 && Boolean(reference.json.authorization),
    { status: reference.status },
  );
  await stopServer();
  await startServer(false, reference.json.authorization, true);
  setStep("U.legacy-entry");
  await pageAt(p, id, "participant-portal");
  await p.locator("#portal-block-label").fill("Synthetic training");
  await p
    .locator("#portal-notice-input")
    .fill("Historical exercise. Synthetic participants only.");
  await p.locator(".portal-group-editor input[required]").fill(parts[0]);
  await p.getByLabel(/^Discipline key/).fill("aikido");
  const waiting = waitR(p, admin(id, "config"), "PUT");
  await button(p, "Save closed configuration").click();
  const original = await waiting;
  check("U.legacy-config", original.status() === 200, {
    status: original.status(),
  });
  const switchOld = (expectedConfigVersion, availability) =>
    http(p, admin(id, "availability"), "POST", {
      expectedConfigVersion,
      availability,
      operationKey: randomUUID(),
    });
  const opened = await switchOld(1, "OPEN");
  const invite = await http(p, admin(id, "passes"), "POST", {
    requestId: null,
    expectedConfigVersion: 2,
    acknowledgeSynthetic: true,
  });
  check(
    "U.legacy-invite",
    opened.status === 200 && invite.status === 200 && !!invite.json.pass,
    { statuses: [opened.status, invite.status] },
  );
  const guest = focus(await tab());
  await guest.goto(origin + "/api/health/ready");
  const use = await http(guest, path + "/access/pass", "POST", {
    pass: invite.json.pass,
  });
  const info = await http(guest, path);
  const started = await http(guest, path + "/access/start", "POST", {
    expectedConfigVersion: 2,
  });
  check(
    "U.real-legacy-code",
    use.status === 200 &&
      info.json.syntheticAlias &&
      started.status === 201 &&
      started.json.privateCode?.length === 43,
    { statuses: [use.status, info.status, started.status] },
  );
  const submit = await http(
    guest,
    path + "/requests",
    "POST",
    initialIntent(info.json, started.json, info.json.syntheticAlias, 0),
  );
  const self = await http(guest, path + "/self");
  check(
    "U.legacy-request",
    submit.status === 201 &&
      self.status === 200 &&
      self.json.workflow === "PENDING",
    { statuses: [submit.status, self.status] },
  );
  const closed = await switchOld(2, "CLOSED");
  check("U.legacy-closed", closed.status === 200, { status: closed.status });
  // No manual construction of a completed pilot row, pass or personal code.
  const legacy = await dbStamp();
  check(
    "U.history",
    legacy.configurations === 1 &&
      legacy.pending === 1 &&
      legacy.credentials === 2,
    legacy,
  );
  await p.goto(origin + "/api/health/ready");
  await stopServer();
  await startServer(false, undefined, true);
  check(
    "U.real-legacy-off",
    (await http(p, admin(id, "config"))).status === 404,
  );
  setStep("U.overlap");
  const previous = await sessions();
  await soon(async () => (await sessions()).connections <= 1, 45000);
  const idle = await sessions();
  check("U.starting-budget", idle.maximum === 4 && idle.connections <= 1, {
    ...idle,
    beforeDrain: previous.connections,
  });
  await startServer(true);
  const peer = "https://127.0.0.1:" + evidence.servers.at(-1).port;
  const n = await p.context().newPage();
  await n.goto(peer + "/api/health/ready");
  const readBoth = await Promise.all([
    http(p, "/api/events"),
    http(n, "/api/events"),
  ]);
  const leases = await sessions();
  check(
    "U.same-session",
    readBoth.every(
      (r) => r.status === 200 && r.json.events.some((x) => x.id === id),
    ) &&
      leases.maximum === 4 &&
      leases.connections >= 2 &&
      leases.connections <= 4,
    { statuses: readBoth.map((x) => x.status), ...leases },
  );
  const historic = await http(n, admin(id, "config"));
  const reopen = await http(n, admin(id, "availability"), "POST", {
    expectedConfigVersion: 3,
    availability: "OPEN",
    noticeApproved: true,
    operationKey: randomUUID(),
  });
  const edit = await http(n, admin(id, "config"), "PUT", {
    ...original.request().postDataJSON(),
    operationKey: randomUUID(),
    expectedConfigVersion: 3,
  });
  check(
    "U.frozen-pilot",
    historic.status === 200 &&
      historic.json.historical === true &&
      historic.json.state.config.availability === "CLOSED" &&
      [edit, reopen].every(
        (r) => r.status === 409 && r.json.code === "HISTORICAL_READ_ONLY",
      ),
    { statuses: [historic.status, reopen.status, edit.status] },
  );
  await n.close();
  await stopServer(true);
  await stopServer();
  setStep("U.only-candidate");
  await startServer();
  await pageAt(p, id, "seminar-operations");
  await button(p.locator(".ps-tabs"), "People and groups").click();
  await visible(p.locator(".ps-card").filter({ hasText: "Group A" }));
  const unchanged = await http(p, tasksUrl);
  check(
    "U.read-original-task-after-upgrade",
    unchanged.status === 200 &&
      JSON.stringify(unchanged.json) === JSON.stringify(taskSnapshot.json),
  );
  await pageAt(p, id, "participant-portal");
  await visible(p.getByText(/^Historical registration/));
  check(
    "U.read-only-ui",
    !(await p
      .locator(".portal-availability-actions,#portal-block-label,.pilot-access")
      .count()),
  );
  const expired = [
    await http(guest, path),
    await http(guest, path + "/self"),
    await http(guest, path + "/access/exchange", "POST", {
      code: started.json.privateCode,
    }),
    await http(guest, path + "/access/pass", "POST", {
      pass: invite.json.pass,
    }),
    await http(p, path + "/window", "POST", { acknowledgeSynthetic: true }),
    await http(p, path + "/admin/passes", "POST", {
      requestId: null,
      expectedConfigVersion: 3,
      acknowledgeSynthetic: true,
    }),
  ];
  check(
    "U.no-legacy-access",
    expired.every((r) => r.status === 404 && hiddenBody(r.json)),
    { statuses: expired.map((r) => r.status) },
  );
  const after = await dbStamp(),
    next = await accountCounts();
  check(
    "U.no-migration-or-reseed",
    JSON.stringify(after) === JSON.stringify(legacy) &&
      JSON.stringify(next) === JSON.stringify(accounts),
    after,
  );
}

function initialIntent(info, access, displayName, index) {
  return {
    expectedRequestVersion: access.requestVersion,
    expectedConfigVersion: info.configVersion,
    privateCodeSaved: true,
    operationKey: randomUUID(),
    declaration: {
      displayName,
      clubId: info.clubs[index].id,
      blockId: info.block.id,
      adultAttestation: true,
      noticeVersion: info.noticeVersion,
    },
  };
}

async function capacityJourney(owner, id) {
  setStep("D.seminar");
  const guest = focus(await tab());
  await guest.goto(origin + "/api/health/ready");
  const path = portal(id);
  const info = (await http(guest, path)).json;
  const start = (n) =>
    http(
      guest,
      path + "/access/start",
      "POST",
      { expectedConfigVersion: info.configVersion, operationKey: randomUUID() },
      { "x-forwarded-for": "192.0.2." + n },
    );
  const budget = async (scope, ms) =>
    db.one(
      "SELECT count::int AS used,ceil(EXTRACT(epoch FROM expires_at-clock_timestamp()))::int AS seconds FROM budograph_private.rate_counter WHERE key_hash=$1",
      [
        privateIdentifier(
          secrets.RATE_LIMIT_HMAC_KEY,
          "portal-d3-v2:" + scope + ":" + ms + ":event",
          id,
        ),
      ],
    );
  const limited = async (label, r, scope, ms, used) => {
    const timing = await budget(scope, ms);
    check(
      "D." + label,
      r.status === 429 &&
        !r.json.privateCode &&
        Number.isInteger(r.retry) &&
        timing.used === used &&
        r.retry > 0 &&
        r.retry >= timing.seconds &&
        r.retry - timing.seconds <= 1,
      { status: r.status, retry: r.retry, ...timing },
    );
  };
  const attack = (n) =>
    http(
      guest,
      path + "/access/exchange",
      "POST",
      { code: randomBytes(32).toString("base64url") },
      { "x-forwarded-for": "198.51.100." + n },
    );
  const guards = [];
  for (let i = 1; i <= 10; i++) guards.push(await attack(i));
  check(
    "D.refused-codes",
    guards.every((x) => x.status === 401 && hiddenBody(x.json)),
  );
  await limited("exchange-guessing", await attack(11), "exchange", 10000, 10);
  const begin = performance.now();
  let first, key;
  // Sequential requests from one shared network. Use a new synthetic
  // participant session for every request. Never retry a failed command.
  for (let batch = 0; batch < 12; batch++) {
    if (batch > 0) {
      const seconds = (await budget("start", 10000)).seconds;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, seconds) * 1000 + 75),
      );
    }
    const ids = new Set();
    for (let i = 1; i <= 5; i++) {
      const n = batch * 5 + i;
      setStep("D.intake." + n);
      await guest.context().clearCookies();
      const session = await start(n);
      check(
        "D.start-" + n,
        session.status === 201 && session.json.privateCode?.length === 43,
        { status: session.status },
      );
      const sent = await http(
        guest,
        path + "/requests",
        "POST",
        initialIntent(info, session.json, "Synthetic adult " + n, n % 2),
      );
      check(
        "D.submit-" + n,
        sent.status === 201 && sent.json.workflow === "PENDING",
        { status: sent.status },
      );
      ids.add(sent.json.requestId);
      if (!first) {
        first = sent.json.requestId;
        key = session.json.privateCode;
      }
    }
    check("D.batch-" + batch, ids.size === 5);
    if (!batch)
      await limited("start-burst", await start(201), "start", 10000, 5);
  }
  await limited("start-seminar", await start(202), "start", 900000, 60);
  const counter = await budget("start", 86400000);
  const actual = await db.one(
    `SELECT count(*)::int AS roots,count(*) FILTER(WHERE workflow='PENDING')::int AS pending,
  (SELECT count(*)::int FROM public.portal_access WHERE event_id=$1 AND kind='CODE') codes,
  (SELECT count(*)::int FROM public.portal_access WHERE event_id=$1 AND kind='SESSION') sessions
  FROM public.portal_registration WHERE event_id=$1`,
    [id],
  );
  check(
    "D.sixty-intake",
    counter.used === 60 && Object.values(actual).every((x) => x === 60),
    { ...actual, elapsedMs: Math.round(performance.now() - begin) },
  );
  const back = await http(guest, path + "/access/exchange", "POST", {
    code: key,
  });
  check(
    "D.exchange-independent",
    back.status === 200 &&
      back.json.requestId === first &&
      !back.json.privateCode,
    { status: back.status },
  );
  const seen = new Set();
  let cursor;
  for (let i = 0; i < 3; i++) {
    const data = await http(
      owner,
      admin(id, "requests") +
        (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
    );
    check(
      "D.page-" + i,
      data.status === 200 &&
        data.json.total === 60 &&
        data.json.rows?.length === [25, 25, 10][i],
      { status: data.status, rows: data.json.rows?.length },
    );
    for (const row of data.json.rows) seen.add(row.id);
    cursor = data.json.nextCursor;
  }
  check("D.complete-list", seen.size === 60 && !cursor && seen.has(first));
  // Flood only the disposable loopback HTTP listener. The application must
  // still admit the organizer's separate, explicit closing command.
  const burst = await Promise.all(
    Array.from({ length: 260 }, () => http(guest, path)),
  );
  const ok = burst.filter((r) => r.status === 200).length;
  const refused = burst.filter(
    (r) => r.status === 429 && r.retry > 0 && r.retry <= 60,
  ).length;
  check(
    "D.bounded-burst",
    ok > 0 && refused > 0 && ok + refused === burst.length,
    { ok, refused },
  );
  await availability(owner, id, "CLOSED", "D.emergency");
  const state = await db.one(`SELECT count(*)::int AS leases,
    count(*) FILTER(WHERE state='idle in transaction')::int AS abandoned,
    (SELECT rolconnlimit::int FROM pg_roles WHERE rolname='budograph_runtime') AS maximum
    FROM pg_stat_activity WHERE usename='budograph_runtime'`);
  check(
    "D.bounded-pool",
    state.leases > 0 &&
      state.leases <= 3 &&
      state.maximum === 4 &&
      !state.abandoned &&
      (await http(owner, admin(id, "config"))).json.state.config
        .availability === "CLOSED",
    state,
  );
}

// A real elapsed-time acceptance. No fake clock, manual session refresh,
// operation retry, owner heartbeat or D3 connection during the interval.
async function durationJourney(owner, id) {
  setStep("T.start");
  const guest = focus(await tab());
  await guest.goto(origin + "/api/health/ready");
  const path = portal(id);
  const info = (await http(guest, path)).json;
  const start = () =>
    http(guest, path + "/access/start", "POST", {
      expectedConfigVersion: info.configVersion,
      operationKey: randomUUID(),
    });
  const first = await start();
  check(
    "T.first-start",
    first.status === 201 && first.json.privateCode?.length === 43,
  );
  const sent = await http(
    guest,
    path + "/requests",
    "POST",
    initialIntent(info, first.json, "Synthetic duration", 0),
  );
  const signedOut = await http(owner, "/api/auth/sign-out", "POST", {});
  check(
    "T.no-issuer",
    sent.status === 201 &&
      signedOut.status === 200 &&
      (await http(owner, admin(id, "config"))).status === 401,
  );
  await owner.context().close();
  const clock = async () =>
    Number(
      (
        await db.one(
          "SELECT floor(EXTRACT(epoch FROM clock_timestamp())*1000)::bigint AS ms",
        )
      ).ms,
    );
  const initial = await clock();
  const startAt = performance.now();
  const long = process.argv[2] === "--compiled-duration";
  const milliseconds = long ? 14410000 : 1000;
  setStep("T.wait");
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
  const elapsed = Math.round(performance.now() - startAt);
  const dbElapsed = (await clock()) - initial;
  check(
    long ? "T.four-hours" : "T.protocol-only",
    !long || (elapsed > 14400000 && dbElapsed > 14400000),
    {
      startUTC: new Date(initial).toISOString(),
      elapsedMs: elapsed,
      dbElapsedMs: dbElapsed,
    },
  );
  setStep("T.old-process");
  const stillOpen = await http(guest, path);
  const session = await http(guest, path + "/self");
  check(
    "T.previous-process",
    stillOpen.status === 200 &&
      stillOpen.json.canStart &&
      session.status === (long ? 401 : 200),
    { portal: stillOpen.status, session: session.status },
  );
  await stopServer();
  await startServer();
  setStep("T.new-process");
  const restored = await http(guest, path + "/access/exchange", "POST", {
    code: first.json.privateCode,
  });
  check(
    "T.protected-return",
    restored.status === 200 &&
      restored.json.requestId === sent.json.requestId &&
      restored.json.workflow === "PENDING",
    { status: restored.status },
  );
  await guest.context().clearCookies();
  const second = await start();
  check(
    "T.another-start",
    second.status === 201 &&
      second.json.requestId !== sent.json.requestId &&
      (await http(guest, path)).json.canStart &&
      (await accountCounts()).mails === 0,
    { status: second.status },
  );
}

async function journey() {
  if (upgrade) return seamless();
  const p = await login(fixture[0]);
  const id = await newEvent(p, "primary", day(21));
  await setProgram(p, id);
  const url = await settings(p, id);
  if (duration) return durationJourney(p, id);
  if (capacity) return capacityJourney(p, id);
  if (edge) return independentEvents(p, id, url);
  const entries = await initialFlow(p, id, url);
  const deadline = recovery ? await reenter(id, url, entries) : 0;
  focus(p);
  await review(p, id, entries);
  await decide(p, id, false);
  await proveRoster(p, id, entries, "C", 3);
  await manualRefusal(p, id);
  const outsider = await firstPublication(p, id, entries);
  if (!recovery) await withdrawal(p, id, entries);
  await removal(p, id, entries, url);
  await suspension(p, id, entries);
  await restart(p, id, entries);
  if (hosted) return hostedJourneyEnd(p, id, entries, outsider, url);
  await expiry(p, id, entries);
  setStep("G.no-side-effects");
  const counts = await accountCounts();
  check(
    "G.only-fixtures-no-emails",
    counts.users === 2 &&
      counts.accounts === 2 &&
      counts.sessions === 2 &&
      counts.invitations === 0 &&
      counts.members === 2 &&
      counts.mails === 0,
    counts,
  );
  await roleMatrix(p, outsider, id);
  if (recovery) await normalWindow(deadline, id, url, entries);
  await head(id, "G.final", 3, 4, "ACTIVE");
}

async function securityContract(tag) {
  const security = await db.one(`SELECT count(*)::int tables,
 count(*) filter(where relrowsecurity)::int rls,
 count(*) filter(where has_table_privilege('budograph_runtime',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'))::int direct_writers,
 count(*) filter(where has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))::int public_grants,
 (SELECT NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT pg_has_role('budograph_runtime','budograph_migrator','MEMBER') FROM pg_roles WHERE rolname='budograph_runtime') runtime_restricted
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN ('public','budograph_private') AND c.relkind='r' AND left(c.relname,7)='portal_'`);
  check(
    "DB." + tag + ".rls",
    security.tables === 15 &&
      security.rls === security.tables &&
      !security.direct_writers &&
      !security.public_grants &&
      security.runtime_restricted,
    security,
  );
  const verified = await db.one(
    `SELECT count(*)::int n, bool_and(length(checksum)=64) complete FROM public.schema_migrations`,
  );
  check(
    "DB." + tag + ".registry",
    verified.n === 25 && verified.complete,
    verified,
  );
}
async function run() {
  lab = localTarget();
  if (hosted) lab.target.stagingCatalog = true;
  setStep("PG17.bootstrap");
  db = await provision(lab, check);
  await securityContract("start");
  setStep("app.start");
  await startServer();
  setStep("chromium");
  const cap = JSON.parse(read(join(files, "browser.json")));
  assert.equal(digest(cap.executablePath), cap.executableSHA256);
  const { chromium } = createRequire(import.meta.url)(cap.playwrightRoot);
  browser = await chromium.launch({
    executablePath: cap.executablePath,
    headless: true,
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-quic",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--ignore-certificate-errors-spki-list=" + lab.pin,
    ],
  });
  evidence.chromium = browser.version();
  await journey();
  await db.verify();
  await securityContract("end");
  check(
    "browser.no-errors-no-egress",
    !evidence.pageErrors &&
      !evidence.external &&
      !evidence.blockedUnknown &&
      !evidence.internalErrors,
  );
}
try {
  await run();
  evidence.verdict = "PASS";
} catch (e) {
  evidence.verdict = "STOP";
  evidence.phase = step;
  evidence.fault = safeFailure(e);
  if (active && !active.isClosed()) {
    evidence.diagnostic = await active
      .evaluate(() => ({
        controls: [
          ...document.querySelectorAll(
            "button,input,select,dialog,h1,h2,[role=alert]",
          ),
        ]
          .filter((el) => el.getClientRects().length)
          .map((el) => el.id || el.classList[0] || el.tagName)
          .filter((v) => /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(v))
          .slice(-28),
      }))
      .catch(() => undefined);
  }
  process.exitCode = 1;
} finally {
  for (const close of [
    () => browser?.close(),
    () => stopServer(true),
    stopServer,
    () => db?.close(),
  ])
    try {
      await close();
    } catch (e) {
      evidence.cleanup = safeFailure(e);
      evidence.verdict = "STOP";
      process.exitCode = 1;
    }
  evidence.finished = new Date().toISOString();
  writeFileSync(
    join(caseDir(), "result.json"),
    JSON.stringify(evidence, null, 2),
    { flag: "wx" },
  );
}
