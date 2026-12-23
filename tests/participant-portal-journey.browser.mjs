// SPDX-License-Identifier: GPL-3.0-only
// PORTAL-HOSTED-02, extending the accepted PH01 journey. Run via tools/run.py. No server, database or credentials from the caller.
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
      ].includes(process.argv[2])),
);
const recovery = process.argv[2] === "--recovery";
const compiled = process.argv[2]?.startsWith("--compiled") ?? false;
const edge = process.argv[2]?.endsWith("edge") ?? false;
const upgrade = process.argv[2]?.endsWith("upgrade") ?? false;
const hosted = upgrade || compiled || edge || process.argv[2] === "--hosted";
let controller;
const passes = new Map();
const evidence = {
  compiled,
  hosted,
  edge,
  upgrade,
  variant: upgrade
    ? "known-good-upgrade-and-overlap"
    : hosted
      ? edge
        ? "pilot-controls"
        : "pilot-journey"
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
async function startServer(overlap = false) {
  const baseline = upgrade && !evidence.servers.length;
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
    controller,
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
      ready.guardChecks.length === (controller ? 23 : 4) &&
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
      ready.enabled === (!hosted || !!controller) &&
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
    msg.closed && msg.outside === 0 && msg.logCount === 0,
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
  setStep("I.independent");
  const config = async (p, x) =>
    (await http(p, admin(x, "config"))).json.state.config;
  const path = portal(id);
  const a = await newTicket(owner, id, 0);
  const wrong = await newTicket(owner, id, 1);
  const first = await register(id, url, 0);
  const other = await login(fixture[1]);
  const second = await newEvent(other, "secondary", day(28));
  await setProgram(other, second, false);
  const url2 = await settings(other, second, false);
  const b = await newTicket(other, second, 3);
  const another = await register(second, url2, 3);
  check(
    "I.independent-requests",
    second !== id &&
      a !== b &&
      first.request !== another.request &&
      url !== url2,
  );
  setStep("I.authority");
  for (const [tag, p, foreign] of [
    ["A", owner, second],
    ["B", other, id],
    ["guest", first.p, id],
  ]) {
    const status = tag === "guest" ? 401 : 403;
    const nav = await http(p, portal(foreign) + "/navigation");
    const calls = [];
    for (const [suffix, body] of [
      ["requests"],
      ["config"],
      [
        "passes",
        {
          requestId: null,
          expectedConfigVersion: 2,
          acknowledgeSynthetic: true,
        },
      ],
      ["publication-previews", {}],
      [
        "availability",
        {
          expectedConfigVersion: 2,
          availability: "CLOSED",
          operationKey: randomUUID(),
        },
      ],
    ]) {
      const r = await http(
        p,
        admin(foreign, suffix),
        body ? "POST" : "GET",
        body,
      );
      calls.push(r.status);
      assert(hiddenBody(r.json));
    }
    check(
      "I.cross-admin-" + tag,
      calls.every((n) => n === status) &&
        nav.status === (tag === "guest" ? 401 : 404) &&
        hiddenBody(nav.json),
      { statuses: calls, nav: nav.status },
    );
  }
  const transfer = await http(other, path + "/window", "POST", {
    acknowledgeSynthetic: true,
  });
  check("I.issuer-must-organize", transfer.status === 403);
  const guest = focus(await tab(390, "bg"));
  await guest.goto(url);
  await visible(guest.locator("#pilot-pass"));
  check(
    "I.localized-pass",
    (await guest.locator("#pilot-pass").getAttribute("type")) === "password" &&
      /[А-Яа-я]{4}/.test(
        await guest.locator("form.portal-recovery").innerText(),
      ) &&
      (await guest.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )),
  );
  setStep("I.private-pass");
  const status = async (p, x, s, body, headers) =>
    http(p, portal(x) + "/access/" + s, "POST", body, headers);
  const accept = (p, x, pass) => status(p, x, "pass", { pass });
  const noTicket = await status(guest, id, "exchange", { code: first.code });
  const forged = await accept(
    guest,
    id,
    a.slice(0, -1) + (a.endsWith("a") ? "b" : "a"),
  );
  const cross = await accept(guest, id, b);
  const cookieCross = await http(first.p, portal(second) + "/self");
  const xBody = await status(
    guest,
    id,
    "pass",
    { pass: a },
    { "x-budograph-portal": "0" },
  );
  check(
    "I.fail-closed-pass",
    [noTicket, forged, cross, cookieCross].every(
      (r) =>
        r.status === 403 &&
        r.json.code === "TEST_PASS_REQUIRED" &&
        hiddenBody(r.json),
    ) &&
      xBody.status === 400 &&
      !(await guest.context().cookies()).some((c) =>
        c.name.startsWith("__Host-bg_"),
      ),
    {
      statuses: [noTicket, forged, cross, cookieCross, xBody].map(
        (r) => r.status,
      ),
    },
  );
  const wrongSlot = await accept(guest, id, wrong);
  const different = await status(
    guest,
    id,
    "exchange",
    { code: first.code },
    { "x-forwarded-for": "192.0.2.31" },
  );
  check(
    "I.borrowed-code-not-enough",
    wrongSlot.status === 200 &&
      different.status === 401 &&
      different.json.code === "ACCESS_UNAVAILABLE" &&
      hiddenBody(different.json),
    { status: different.status },
  );
  const v = (await config(owner, id)).version;
  const replay = await status(
    first.p,
    id,
    "start",
    { expectedConfigVersion: v },
    { "x-forwarded-for": "198.51.100.11" },
  );
  check(
    "I.no-replay-new-account",
    replay.status === 409 &&
      replay.json.code === "PASS_ALREADY_USED" &&
      (
        await db.one(
          "SELECT count(*)::int n FROM public.portal_registration WHERE event_id=$1",
          [id],
        )
      ).n === 1,
    { status: replay.status, code: replay.json.code },
  );
  focus(owner);
  await pageAt(owner, id, "participant-management");
  const row = owner
    .locator(".management-table tbody tr")
    .filter({ hasText: people[0] });
  await row.locator(".management-row-button").click();
  const valid = await returnTicket(owner, id, first, "request");
  const denied = await status(guest, id, "pass", { pass: valid });
  const noStart = await status(guest, id, "start", {
    expectedConfigVersion: v,
  });
  check(
    "I.return-may-not-create",
    denied.status === 200 && noStart.status === 403,
    { status: noStart.status },
  );
  const fresh = focus(await tab(390));
  await fresh.goto(url);
  await admitTester(fresh, id, valid, "reentry");
  await fresh.locator("#portal-enter-code").fill(first.code);
  const [response] = await Promise.all([
    waitR(fresh, path + "/access/exchange"),
    button(fresh, "Open my request").click(),
  ]);
  await visible(fresh.getByText("Submitted, awaiting review", { exact: true }));
  const resumed = await http(fresh, path + "/self");
  check(
    "I.return-exchange",
    response.status() === 200 &&
      resumed.json.requestId === first.request &&
      !JSON.stringify(resumed.json).includes(first.code) &&
      fresh.url() === url &&
      !(await fresh.evaluate(
        (code) => JSON.stringify([localStorage, sessionStorage]).includes(code),
        first.code,
      )),
  );
  setStep("I.private-browser");
  await fresh.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    ),
  );
  check(
    "I.bfcache-private-blank",
    !(await fresh.locator("body").innerText()).includes(
      "Submitted, awaiting review",
    ),
  );
  await fresh.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
  await visible(fresh.getByText("Submitted, awaiting review", { exact: true }));
  await fresh.context().setOffline(true);
  await soon(
    async () =>
      !(await fresh.locator("body").innerText()).includes(
        "Submitted, awaiting review",
      ),
  );
  await fresh.context().setOffline(false);
  await fresh.reload();
  await visible(fresh.getByText("Submitted, awaiting review", { exact: true }));
  check(
    "I.offline-recheck",
    (await http(fresh, path + "/self")).json.requestId === first.request,
  );
  const replace = await accept(fresh, id, wrong);
  const noAdopt = await http(fresh, path + "/self");
  check(
    "I.no-session-inheritance",
    replace.status === 200 &&
      noAdopt.status === 401 &&
      !(await fresh.context().cookies()).some(
        (c) => c.name === "__Host-bg_portal",
      ),
  );
  setStep("I.rate");
  const invalid = await status(
    guest,
    id,
    "exchange",
    { code: randomBytes(32).toString("base64url") },
    { "x-forwarded-for": "192.0.2.111" },
  );
  const overLimit = () =>
    status(
      guest,
      id,
      "exchange",
      { code: first.code },
      { "x-forwarded-for": "203.0.113.200", "x-real-ip": "203.0.113.6" },
    );
  const over = await overLimit();
  const windows = () =>
    db.rows(
      "SELECT cardinality(samples) AS n FROM budograph_private.portal_rate_window WHERE scope='START15' ORDER BY n",
    );
  const rates = await windows();
  check(
    "I.global-network-window",
    invalid.status === 401 &&
      over.status === 429 &&
      over.json.code === "RATE_LIMITED" &&
      over.retry > 0 &&
      over.retry <= 900 &&
      rates.map((w) => w.n).join() === "1,5",
    { statuses: [invalid.status, over.status], retry: over.retry, rates },
  );
  await stopServer();
  await startServer();
  const again = await overLimit();
  check(
    "I.persistent-window",
    again.status === 429 &&
      (await windows()).map((w) => w.n).join() === "1,5" &&
      (await http(first.p, path + "/self")).json.requestId === first.request,
  );
  setStep("I.kill");
  focus(owner);
  await pageAt(owner, id, "participant-portal");
  await availability(owner, id, "PAUSED", "I");
  const existing = await http(first.p, path);
  const pauseInvite = await http(owner, admin(id, "passes"), "POST", {
    acknowledgeSynthetic: true,
    expectedConfigVersion: (await config(owner, id)).version,
    requestId: null,
  });
  check(
    "I.pause-retains-access",
    existing.status === 200 &&
      !existing.json.canStart &&
      existing.json.availability === "PAUSED" &&
      pauseInvite.status === 409 &&
      (await http(first.p, path + "/self")).json.requestId === first.request,
  );
  await availability(owner, id, "CLOSED", "I");
  const closed = await http(first.p, path + "/self");
  const otherState = await http(another.p, portal(second) + "/self");
  check(
    "I.event-stop-only-one",
    closed.status === 403 &&
      hiddenBody(closed.json) &&
      otherState.status === 200 &&
      otherState.json.requestId === another.request &&
      (await config(other, second)).availability === "OPEN",
  );
  await availability(owner, id, "OPEN", "I");
  const stale = await accept(guest, id, a);
  const outdated = await http(first.p, path + "/self");
  check(
    "I.reopen-no-revival",
    stale.status === 403 &&
      outdated.status === 403 &&
      hiddenBody(outdated.json),
  );
  const b2 = await newTicket(owner, id, 2);
  check(
    "I.independent-new-pass",
    (await accept(guest, id, b2)).status === 200 &&
      (await http(guest, path)).json.canStart &&
      !(await http(guest, path + "/self")).json.requestId,
  );
  setStep("I.global");
  await controllingPage.goto(origin + "/events");
  const signOut = waitR(controllingPage, "/api/auth/sign-out");
  await controllingPage.locator(".account-control--desktop button").click();
  const stopped = { status: (await signOut).status() };
  await controllingPage.waitForURL(origin + "/login");
  check("I.controller-UI-logout", stopped.status === 200);
  const revoke = await accountCounts();
  check(
    "I.emergency-signout",
    stopped.status === 200 && revoke.sessions === 2 && revoke.members === 2,
    { status: stopped.status, ...revoke },
  );
  const samples = () =>
    db.one(
      "SELECT count(*)::int keys,coalesce(sum(cardinality(samples)),0)::int total FROM budograph_private.portal_rate_window",
    );
  const frozen = await samples();
  const proveStopped = async (tag) => {
    const checks = [
      await http(owner, admin(id, "config")),
      await http(other, admin(second, "requests")),
      await http(another.p, portal(second) + "/self"),
      await http(another.p, personal(second)),
      await http(owner, pub(id, "previews"), "POST", {}),
      await status(guest, id, "start", { expectedConfigVersion: 1 }),
      await http(guest, path),
      await accept(guest, second, b),
    ];
    const nav = await http(other, portal(second) + "/navigation");
    const measured = await samples();
    check(
      "I.no-charge-after-stop-" + tag,
      frozen.total === measured.total && frozen.keys === measured.keys,
      measured,
    );
    check(
      "I.global-stopped-" + tag,
      checks.every((c) => c.status === 404 && hiddenBody(c.json)) &&
        nav.status === 200 &&
        nav.json.available === false &&
        (await http(other, "/api/health/ready")).status === 200 &&
        (await http(other, "/api/events")).json.events.some(
          (x) => x.id === second,
        ),
      { statuses: checks.map((c) => c.status), nav: nav.status },
    );
  };
  await proveStopped("both");
  await stopServer();
  // Explicitly prove that the local socket is unavailable while no owner
  // process holds it. No response substitution or automatic command replay.
  assert(!worker && !shadow && !peers.has(origin));
  const blocked = evidence.shutdownReads;
  const wasDenied = await other.evaluate(async () => {
    try {
      await fetch("/api/health/ready", {
        credentials: "omit",
        cache: "no-store",
      });
      return false;
    } catch {
      return true;
    }
  });
  check(
    "I.local-restart-interlock",
    wasDenied &&
      evidence.shutdownReads > blocked &&
      !evidence.external &&
      !evidence.blockedUnknown,
  );
  await startServer();
  await proveStopped("restart");
  const subsequent = await login({ ...fixture[0], label: "new-session" });
  const reference = await http(subsequent, path + "/window", "POST", {
    acknowledgeSynthetic: true,
  });
  check(
    "I.new-login-no-revival",
    reference.status === 200 &&
      reference.json.authorization !== controller &&
      !(await http(subsequent, path + "/navigation")).json.available,
  );
  controller = reference.json.authorization;
  await stopServer();
  await startServer();
  const old = await http(another.p, portal(second) + "/self");
  const oldTicket = await accept(guest, second, b);
  check(
    "I.new-window-no-old-bearers",
    old.status === 403 &&
      oldTicket.status === 403 &&
      (await http(other, portal(second) + "/navigation")).json.available &&
      (await config(other, second)).availability === "OPEN",
  );
  await head(id, "I.first", 0, 0, "NONE");
  await head(second, "I.second", 0, 0, "NONE");
  const end = await accountCounts();
  check(
    "I.only-synthetic-fixtures",
    end.sessions === 3 &&
      end.users === 2 &&
      end.accounts === 2 &&
      end.invitations === 0 &&
      end.mails === 0 &&
      end.members === 2,
    end,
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
  await field.fill("");

  let writes = 0;
  const count = (req) => {
    if (new URL(req.url()).pathname === path && req.method() === "PUT")
      writes++;
  };
  p.on("request", count);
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
  await field.fill("aikido");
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
    hosted
      ? closed.status === 403 && closed.json.code === "TEST_PASS_REQUIRED"
      : closed.status === 404,
  );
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
  if (hosted) await admitTester(p, id, passes.get(n), n);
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
    const alias = p.locator("#portal-name");
    people[n] = await alias.inputValue();
    check(
      "H.only-identifier." + n,
      /^Aikido [0-9A-F]{10}$/.test(people[n]) &&
        (await alias.getAttribute("readonly")) !== null &&
        !(await p.locator("#portal-email,#portal-experience").count()),
    );
  } else await p.locator("#portal-name").fill(people[n]);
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
        ["displayName", "Invented input"],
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
          "H.synthetic." + key,
          bad.status === 400 && bad.json.code === "SYNTHETIC_ONLY",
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
  return { p, code, request: saved.requestId };
}
async function initialFlow(p, id, url) {
  const entries = [];
  const before = await accountCounts();
  for (let n = 0; n < 4; n++) {
    if (hosted) await newTicket(p, id, n);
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
          info.json.syntheticAlias === people[i] &&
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
    status ===
      (state === "DENIED"
        ? hosted &&
          (tag === "D.organizer-cannot-act-as-participant" ||
            tag === "D.unrelated-cannot-view")
          ? 403
          : 401
        : 200) &&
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
    await visible(
      hosted
        ? visitor.locator("#pilot-pass")
        : button(visitor, "I have a private code"),
    );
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
  await visible(
    hosted
      ? outsider.locator("#pilot-pass")
      : button(outsider, "I have a private code"),
  );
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
  if (hosted) await admitTester(p, id, passes.get(1), "revoked");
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
      evidence.servers.length === (hosted ? 3 : 2) &&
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
let controllingPage;
async function prepareHosted(owner, id) {
  setStep("H.off");
  const base = portal(id);
  const info = await http(owner, base),
    config = await http(owner, base + "/admin/config");
  const nav = await http(owner, base + "/navigation");
  const ready = await http(owner, "/api/health/ready");
  check(
    "H.disabled-by-default",
    info.status === 404 &&
      config.status === 404 &&
      nav.status === 200 &&
      !nav.json.available &&
      ready.status === 200,
    { statuses: [info.status, config.status, nav.status, ready.status] },
  );
  const fixtures = await db.one(
    'SELECT count(*)::int n FROM public."user" WHERE "emailVerified" AND active',
  );
  check("H.verified-synthetic-organizers", fixtures.n === 2);
  const no = await http(owner, base + "/window", "POST", {
    acknowledgeSynthetic: false,
  });
  const badHeader = await http(
    owner,
    base + "/window",
    "POST",
    { acknowledgeSynthetic: true },
    { "x-budograph-portal": "0" },
  );
  check(
    "H.window-requires-explicit-approval",
    no.status === 403 && badHeader.status === 403,
  );
  controllingPage = await login({ ...fixture[0], label: "controller" });
  setStep("H.controller");
  await controllingPage.goto(origin + "/events");
  const section = controllingPage.locator(".pilot-access");
  await section.locator("summary").click();
  check(
    "H.window-positive-consent",
    await section.getByRole("button").isDisabled(),
  );
  await section.locator("input[type=checkbox]").check();
  const response = waitR(controllingPage, base + "/window");
  await section.getByRole("button").click();
  const received = await response;
  check("H.window-accepted", received.ok(), { status: received.status() });
  controller = await section.locator("input[readonly]").inputValue();
  const data = await received.json();
  check(
    "H.signed-reference",
    controller === data.authorization &&
      /^\d{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/.test(controller) &&
      Date.parse(data.expiresAt) - Number(controller.slice(0, 13)) ===
        14400000 &&
      !(await http(owner, base + "/navigation")).json.available &&
      !(await controllingPage.evaluate(
        (value) =>
          JSON.stringify([localStorage, sessionStorage]).includes(value),
        controller,
      )),
  );
  await section.getByRole("button", { name: "Hide and clear" }).click();
  await stopServer();
  setStep("H.restart-enabled");
  await startServer();
  const testSession = await http(owner, "/api/events");
  const checkNav = await http(owner, base + "/navigation");
  check(
    "H.own-session-survives",
    testSession.status === 200 &&
      testSession.json.events.some((q) => q.id === id) &&
      checkNav.json.available === true &&
      checkNav.json.syntheticOnly === true,
    { status: testSession.status, nav: checkNav.status },
  );
  const block = await http(owner, "/api/auth/sign-up/email", "POST", {
    email: "fixture@example.invalid",
    name: "Synthetic",
    password: random(),
  });
  check(
    "H.no-Better-Auth-signup",
    block.status === 404 && (await accountCounts()).users === 2,
    { status: block.status },
  );
  focus(owner);
}

async function newTicket(owner, id, n) {
  const section = owner.locator(".pilot-access");
  setStep("H.invite." + n);
  if (!(await section.evaluate((el) => el.open)))
    await section.locator("summary").click();
  await section.locator("input[type=checkbox]").check();
  const pending = waitR(owner, admin(id, "passes"));
  await section.getByRole("button").click();
  const r = await pending;
  check("H.invite." + n, r.status() === 200, { status: r.status() });
  const value = await section.locator("input[readonly]").inputValue();
  const verified = await r.json();
  check(
    "H.invitation-private." + n,
    value === verified.pass &&
      /^N\.[a-f0-9]{32}\./.test(value) &&
      Date.parse(verified.expiresAt) > Date.now() &&
      !owner.url().includes(value) &&
      !(await owner.evaluate(
        (v) => JSON.stringify([localStorage, sessionStorage]).includes(v),
        value,
      )),
  );
  await section.getByRole("button", { name: "Hide and clear" }).click();
  passes.set(n, value);
  return value;
}

async function admitTester(p, id, pass, tag) {
  const path = portal(id);
  setStep("H.enter." + tag);
  await visible(p.locator("#pilot-pass"));
  const [untrusted, challenge] = await Promise.all([
    http(p, path),
    http(p, path + "/self"),
  ]);
  check(
    "H.no-public-info." + tag,
    untrusted.status === 403 &&
      challenge.status === 403 &&
      untrusted.json.code === "TEST_PASS_REQUIRED" &&
      !untrusted.json.eventId &&
      hiddenBody(untrusted.json) &&
      !(await p.locator("body").innerText()).includes("Journey primary") &&
      untrusted.cache?.includes("no-store") &&
      untrusted.referrer === "no-referrer",
  );
  await p.locator("#pilot-pass").fill(pass);
  const submitted = waitR(p, path + "/access/pass");
  await p.locator("form.portal-recovery button[type=submit]").click();
  const result = await submitted;
  const prior = (await p.context().cookies()).find(
    (c) => c.name === "__Host-bg_pilot",
  );
  check(
    "H.secure-pass." + tag,
    result.status() === 200 &&
      prior?.httpOnly &&
      prior.secure &&
      prior.sameSite === "Strict" &&
      prior.path === "/" &&
      prior.value === pass &&
      !p.url().includes(pass) &&
      !(await p.evaluate(
        (v) => JSON.stringify([localStorage, sessionStorage]).includes(v),
        pass,
      )),
    { status: result.status() },
  );
}

async function returnTicket(owner, id, entry, tag) {
  setStep("H.return." + tag);
  const section = owner.locator(".pilot-access:visible");
  await section.locator("summary").click();
  await section.locator("input[type=checkbox]").check();
  const response = waitR(owner, admin(id, "passes"));
  await section.getByRole("button").click();
  const r = await response;
  check(
    "H.return-permission." + tag,
    r.ok() && r.request().postDataJSON().requestId === entry.request,
    { status: r.status() },
  );
  const result = await section.locator("input[readonly]").inputValue();
  check(
    "H.return-scoped." + tag,
    result === (await r.json()).pass &&
      result.startsWith("R." + entry.request.replaceAll("-", "") + "."),
  );
  await section.getByRole("button", { name: "Hide and clear" }).click();
  return result;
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

async function hostedJourneyEnd(owner, id, entries, outsider) {
  setStep("H.post");
  await ownSchedule(id, entries, 0, 3, "H.pre-stop");
  const record = await accountCounts();
  check(
    "H.only-organizer-accounts",
    record.users === 2 &&
      record.accounts === 2 &&
      record.sessions === 3 &&
      record.invitations === 0 &&
      record.members === 1 &&
      record.mails === 0,
    record,
  );
  const path = portal(id);
  const access = await http(outsider, path + "/admin/passes", "POST", {
    acknowledgeSynthetic: true,
    expectedConfigVersion: 4,
    requestId: entries[0].request,
  });
  check("H.outsider-no-return-invite", access.status === 403, {
    status: access.status,
  });
  focus(owner);
  await owner.locator(".roster-row").filter({ hasText: people[0] }).click();
  await returnTicket(owner, id, entries[0], "roster");
  await pageAt(owner, id, "participant-portal");
  await visible(button(owner, "Close registration"));
  setStep("H.emergency");
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    const denied = await http(owner, pub(id, "commands"), "POST", {
      action: "SUSPEND",
      confirmed: false,
      operationKey: randomUUID(),
      versionId: randomUUID(),
      reason: "EMERGENCY",
      epoch: 4,
      revision: 3,
    });
    statuses.push(denied.status);
    if (denied.status === 429) break;
    assert.equal(denied.json.code, "EXPLICIT_APPROVAL_REQUIRED");
  }
  check(
    "H.review-quota",
    statuses.at(-1) === 429 && statuses.slice(0, -1).every((s) => s === 409),
    { statuses },
  );
  await lostClose(owner, id);
  const closed = (await http(owner, admin(id, "config"))).json.state.config;
  const stopped = await http(entries[0].p, personal(id));
  check(
    "H.no-schedule-after-close",
    closed.availability === "CLOSED" &&
      stopped.status === 403 &&
      hiddenBody(stopped.json),
    { status: stopped.status },
  );
  for (const action of ["PAUSED", "OPEN"]) {
    const denied = await http(owner, admin(id, "availability"), "POST", {
      expectedConfigVersion: closed.version,
      availability: action,
      operationKey: randomUUID(),
    });
    check(
      "H.cannot-reactivate-" + action,
      denied.status === 409 &&
        denied.json.code ===
          (action === "PAUSED"
            ? "REGISTRATION_CLOSED"
            : "SUSPEND_BEFORE_REOPEN"),
      { status: denied.status, code: denied.json.code },
    );
  }
  await entries[0].p.reload();
  await visible(entries[0].p.locator("#pilot-pass"));
  check(
    "H.blank-after-shutdown",
    !(await entries[0].p.locator(".pub-list li").count()) &&
      !/Shared Jo|North training|South training/.test(
        await entries[0].p.locator("body").innerText(),
      ),
  );
  await head(id, "H.final", 3, 4, "ACTIVE");
  // A rollback to disabled mode is a forward configuration change. It must
  // preserve already-derived counts, signed-in accounts and all prior rows.
  setStep("H.back-to-off");
  const stable = await accountCounts();
  await stopServer();
  controller = undefined;
  await startServer();
  const next = await accountCounts();
  const responses = [
    await http(owner, "/api/health/ready"),
    await http(owner, "/api/events"),
    await http(owner, path + "/navigation"),
    await http(owner, path + "/admin/config"),
    await http(entries[2].p, personal(id)),
    await http(entries[2].p, path + "/self"),
  ];
  const offStatuses = responses.map((x) => x.status);
  check(
    "H.OFF-with-history",
    offStatuses.join() === "200,200,200,404,404,404" &&
      responses[1].json.events.some((x) => x.id === id) &&
      !responses[2].json.available &&
      JSON.stringify(stable) === JSON.stringify(next),
    { offStatuses, stable, next },
  );
  await manualRefusal(owner, id, "H.OFF");
  await head(id, "H.OFF.preserved", 3, 4, "ACTIVE");
  await entries[2].p.reload();
  await soon(
    async () =>
      await entries[2].p.locator(".portal-state [role=alert]").isVisible(),
  );
  check(
    "H.OFF-no-content",
    !(await entries[2].p
      .locator(".pub-list li,#pilot-pass,#portal-name")
      .count()),
  );
  await owner.goto(origin + "/events");
  await visible(owner.locator(".pilot-access"));
  check(
    "H.OFF-no-business-navigation",
    !(await owner
      .locator(
        "a[href$='/participant-portal'],a[href$='/participant-management']",
      )
      .count()),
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
    "U.f649-real-task",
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
    "U.f649-real-setup",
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
  setStep("U.first-overlap");
  await startServer(true);
  const peer = () => "https://127.0.0.1:" + evidence.servers.at(-1).port;
  const onPeer = async (page) => {
    const twin = await page.context().newPage();
    twin.on("pageerror", () => evidence.pageErrors++);
    twin.setDefaultTimeout(7500);
    await twin.goto(peer() + "/api/health/ready");
    return twin;
  };
  const n = await onPeer(p);
  const readBoth = await Promise.all([
    http(p, "/api/events"),
    http(n, "/api/events"),
  ]);
  const leases = await sessions();
  const off = await http(n, admin(id, "config"));
  const hint = await http(n, "/api/participant-portal/navigation");
  check(
    "U.unchanged-f649-session",
    readBoth.every(
      (r) => r.status === 200 && r.json.events.some((x) => x.id === id),
    ) &&
      leases.connections >= 2 &&
      leases.maximum === 4 &&
      leases.connections <= 4 &&
      hint.status === 200 &&
      hint.json.canPrepareWindow &&
      !hint.json.available.length &&
      off.status === 404,
    { statuses: readBoth.map((x) => x.status), ...leases },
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
  const after = await dbStamp(),
    next = await accountCounts();
  check(
    "U.no-migration-or-reseed",
    JSON.stringify(before) === JSON.stringify(after) &&
      JSON.stringify(accounts) === JSON.stringify(next),
    after,
  );
  await prepareHosted(p, id);
  const url = await settings(p, id, false);
  const pass = await newTicket(p, id, 0);
  const guest = focus(await tab());
  await guest.goto(url);
  await admitTester(guest, id, pass, "overlap");
  await visible(button(guest, "Start a request"));
  const current = (await http(p, admin(id, "config"))).json.state.config
    .version;
  setStep("U.active-overlap");
  await startServer(true);
  const twin = await onPeer(guest);
  const twinOwner = await onPeer(p);
  const shared = await http(twin, path);
  const more = await sessions();
  check(
    "U.cross-process-grant",
    shared.status === 200 &&
      shared.json.canStart &&
      shared.json.configVersion === current &&
      more.maximum === 4 &&
      more.connections >= 2 &&
      more.connections <= 4,
    more,
  );
  // A fresh start and an emergency close deliberately contend for the
  // same Event row on independent server processes. Both serial orders
  // are legitimate; post-close reads must never return the root.
  const [closed, start] = await Promise.all([
    http(p, admin(id, "availability"), "POST", {
      availability: "CLOSED",
      expectedConfigVersion: current,
      operationKey: randomUUID(),
    }),
    http(twin, path + "/access/start", "POST", {
      expectedConfigVersion: current,
    }),
  ]);
  const rows = await db.one(
    `SELECT
    (SELECT count(*)::int FROM public.portal_registration WHERE event_id=$1) roots,
    (SELECT count(*)::int FROM public.portal_access WHERE event_id=$1) credentials,
    (SELECT count(*)::int FROM public.portal_registration_revision WHERE event_id=$1) revisions,
    (SELECT count(*)::int FROM public.portal_person WHERE event_id=$1) people`,
    [id],
  );
  const started = start.status === 201;
  check(
    "U.serial-order-close-vs-start",
    closed.status === 200 &&
      (started || start.status === 403) &&
      rows.roots === Number(started) &&
      rows.credentials === Number(started) * 2 &&
      rows.revisions === 0 &&
      rows.people === 0,
    { close: closed.status, start: start.status, ...rows },
  );
  const stopped = [
    await http(guest, path + "/self"),
    await http(twin, path + "/self"),
    await http(twin, path + "/access/start", "POST", {
      expectedConfigVersion: current,
    }),
  ];
  check(
    "U.no-revival-across-processes",
    stopped.every((r, i) => {
      // If CLOSE won, there is no session cookie: the access module
      // rejects it at the format gate before consulting the closed event.
      const absent = i < 2 && !started;
      return (
        r.status === (absent ? 401 : 403) &&
        r.json.code ===
          (absent ? "ACCESS_UNAVAILABLE" : "TEST_PASS_REQUIRED") &&
        hiddenBody(r.json) &&
        !r.json.requestId &&
        !r.json.privateCode
      );
    }),
    { statuses: stopped.map((x) => x.status) },
  );
  const kill = await http(controllingPage, "/api/auth/sign-out", "POST", {});
  const both = await Promise.all([
    http(p, admin(id, "config")),
    http(twinOwner, admin(id, "config")),
  ]);
  check(
    "U.kill-active-processes",
    kill.status === 200 &&
      both.every((r) => r.status === 404 && hiddenBody(r.json)),
    { statuses: both.map((x) => x.status) },
  );
  await twin.close();
  await twinOwner.close();
  await stopServer(true);
  const finalStamp = await dbStamp(),
    finalCounts = await accountCounts();
  check(
    "U.after-overlap",
    finalCounts.users === 2 &&
      finalCounts.invitations === 0 &&
      finalCounts.mails === 0 &&
      finalStamp.program_digest === before.program_digest &&
      finalStamp.configurations === 1 &&
      (await http(p, "/api/health/ready")).status === 200 &&
      (await http(p, "/api/events")).json.events.some((x) => x.id === id),
    finalStamp,
  );
}

async function journey() {
  if (upgrade) return seamless();
  const p = await login(fixture[0]);
  const id = await newEvent(p, "primary", day(21));
  if (hosted) await prepareHosted(p, id);
  await setProgram(p, id);
  const url = await settings(p, id);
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
  if (hosted) return hostedJourneyEnd(p, id, entries, outsider);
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
