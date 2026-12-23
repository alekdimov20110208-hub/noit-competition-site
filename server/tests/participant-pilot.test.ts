// SPDX-License-Identifier: GPL-3.0-only
// Pure policy tests. No listener, connection URL, credentials or network.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import {
  issueWindow,
  pilotDuration,
  pilotProfile,
  portalMode,
  readWindow,
} from "../src/participant-portal/profile.ts";
import {
  testerCookie,
  testerHeader,
  createHostedPilot,
  admission,
} from "../src/participant-portal/hosted.ts";
import {
  supported,
  onlySynthetic,
  requireOperational,
} from "../src/participant-portal/eligibility.ts";
import type {
  RegistrationDeclaration,
  PortalConfig,
} from "../src/participant-portal/model.ts";
import {
  verifiedD3,
  assertCleanDeployment,
} from "../src/staging/deployment.ts";
import { STAGING } from "../src/staging/target.ts";

const key = () => randomBytes(32).toString("base64");
const id = () => randomUUID();
const release = {
  origin: STAGING.origin,
  source: "unreleased-test",
  commit: "unreleased-test",
};
const enabled = { BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "true" };
const staging = {
  NODE_ENV: "production",
  BUDOGRAPH_DEPLOYMENT_ENV: "staging",
  ...enabled,
};
const noDatabase = {
  connect: async () => {
    throw Error("unexpected database call");
  },
};
const no = { code: "CONTROLS_UNAVAILABLE" };

test("absent or explicit OFF never mounts a portal", () => {
  for (const scope of [
    {},
    { NODE_ENV: "production" },
    { NODE_ENV: "production", BUDOGRAPH_DEPLOYMENT_ENV: "staging" },
  ]) {
    assert.equal(portalMode(scope), "OFF");
    assert.equal(
      portalMode({ ...scope, BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "false" }),
      "OFF",
    );
  }
  assert.equal(verifiedD3(release), false);
  assert.throws(() =>
    assertCleanDeployment({ NODE_ENV: "production", ...enabled }),
  );
});

test("incomplete or conflicting combinations are refused, including local labels on hosts", () => {
  const flags = {
    BUDOGRAPH_PORTAL_PROFILE: pilotProfile,
    BUDOGRAPH_PORTAL_WINDOW: issueWindow(release, key(), id()).authorization,
  };
  assert.equal(portalMode({ ...staging, ...flags }), "D3");
  assert.equal(portalMode({ ...enabled, HOST: "127.0.0.1" }), "LOCAL");
  for (const config of [
    staging,
    { ...enabled, HOST: "0.0.0.0" },
    { ...enabled, RENDER: "true" },
    { ...enabled, RENDER_SERVICE_ID: STAGING.service },
    { ...enabled, NODE_ENV: "production" },
    { ...staging, BUDOGRAPH_PORTAL_PROFILE: pilotProfile },
    { ...staging, BUDOGRAPH_PORTAL_WINDOW: flags.BUDOGRAPH_PORTAL_WINDOW },
    { ...staging, ...flags, BUDOGRAPH_DEPLOYMENT_ENV: "production" },
    { ...staging, ...flags, TRUSTED_PROXY_IPS: "127.0.0.1" },
    { ...staging, ...flags, BUDOGRAPH_PORTAL_MODE: "override" },
    { ...staging, ...flags, BUDOGRAPH_PORTAL_PROFILE: "draft" },
    { ...staging, ...flags, BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "false" },
    { ...staging, ...flags, BUDOGRAPH_PORTAL_WINDOW: "on" },
    {
      ...staging,
      ...flags,
      BUDOGRAPH_PORTAL_WINDOW: flags.BUDOGRAPH_PORTAL_WINDOW + "\n",
    },
    { ...enabled, ...flags },
  ]) {
    assert.equal(portalMode(config), null);
  }
});

test("window is a signed, short-lived, session-specific, non-login release reference", () => {
  const hmac = key(),
    session = id();
  const result = issueWindow(release, hmac, session);
  const grant = { ...release, window: result.authorization };
  assert(!JSON.stringify(result).includes(session));
  assert(!JSON.stringify(result).includes(hmac));
  const parsed = readWindow(grant, hmac);
  assert(
    parsed &&
      parsed.expires - parsed.issued === pilotDuration &&
      parsed.expires === Date.parse(result.expiresAt),
  );
  assert.notEqual(
    issueWindow(release, hmac, id()).authorization,
    result.authorization,
  );
  for (const changed of [
    { commit: id() },
    { source: id() },
    { origin: "https://other.invalid" },
    { window: "" },
    { window: grant.window.replace(/.$/, (c) => (c === "0" ? "1" : "0")) },
    { window: grant.window.replace(/^\d{13}/, String(parsed.issued + 1)) },
  ]) {
    assert.equal(readWindow({ ...grant, ...changed }, hmac), null);
    assert.throws(
      () => createHostedPilot(noDatabase, { ...grant, ...changed }, hmac),
      no,
    );
  }
  assert.equal(readWindow(grant, key()), null);
  assert.throws(
    () =>
      createHostedPilot(
        noDatabase,
        {
          ...release,
          window: issueWindow(
            { ...release, origin: "https://other.invalid" },
            hmac,
            id(),
          ).authorization,
        },
        hmac,
      ),
    no,
  );
});

test("controller clock rejects premature or expired windows without a lease", (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const k = key(),
    window = issueWindow(release, k, id()).authorization;
  const pilot = createHostedPilot(noDatabase, { ...release, window }, k);
  pilot.clock();
  t.mock.timers.setTime(now - 1);
  assert.throws(pilot.clock, { code: "NOT_FOUND" });
  t.mock.timers.setTime(now + pilotDuration);
  assert.throws(pilot.clock, { code: "NOT_FOUND" });
});

test("unissued credentials never probe a database or disclose an event", () => {
  const k = key(),
    window = issueWindow(release, k, id()).authorization;
  const pilot = createHostedPilot(noDatabase, { ...release, window }, k);
  for (const input of [
    undefined,
    null,
    true,
    {},
    7,
    "",
    id(),
    window,
    "X".repeat(181),
    "N." + "a".repeat(32) + ".7." + Date.now() + "." + "0".repeat(64),
  ])
    assert.throws(() => pilot.authorize(id(), input), {
      code: "TEST_PASS_REQUIRED",
    });
  assert.throws(() => pilot.admin.digest("SESSION", id(), key()), {
    code: "TEST_PASS_REQUIRED",
  });
});

test("host-only pilot cookie is Secure, HttpOnly, SameSite Strict and rejects ambiguous duplicates", () => {
  assert.equal(testerCookie("a=v; __Host-bg_pilot=one; b=x"), "one");
  assert.equal(testerCookie("__Host-bg_pilot=x; __Host-bg_pilot=y"), null);
  assert.equal(testerCookie("bg_pilot=two"), null);
  const cookie = testerHeader("one", Date.now() + 60000);
  assert.match(
    cookie,
    /^__Host-bg_pilot=one; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=\d+$/,
  );
  assert(!cookie.includes("Domain"));
  assert(testerHeader("", 0).endsWith("Max-Age=0"));
});

test("public admission bounds concurrent work and leaves the independent emergency lane usable", async () => {
  const take = admission(2, 3),
    stop = admission(1, 1);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = take(() => gate),
    second = take(() => gate);
  await assert.rejects(
    take(async () => assert.fail()),
    { code: "RATE_LIMITED" },
  );
  await stop(async () => {
    release();
  });
  await Promise.all([first, second]);
  await assert.rejects(
    take(async () => {
      throw Error("disconnect");
    }),
    /disconnect/,
  );
  await assert.rejects(
    take(async () => assert.fail()),
    { code: "RATE_LIMITED" },
  );
});

test("hosted configuration requires explicit aikido and disallows personal fields", () => {
  const fieldPolicy = {
    preferredGroupId: true,
    experienceText: false,
    contactEmail: false,
    personalEquipment: false,
  };
  for (const disciplineKey of [null, "", "Aikido", "aikido ", "other"]) {
    assert(!supported({ disciplineKey, fieldPolicy }, true));
    assert(!supported({ disciplineKey, fieldPolicy }, false));
  }
  for (const field of ["experienceText", "contactEmail", "personalEquipment"])
    assert(
      !supported(
        {
          disciplineKey: "aikido",
          fieldPolicy: { ...fieldPolicy, [field]: true },
        },
        true,
      ),
    );
  assert(supported({ disciplineKey: "aikido", fieldPolicy }, true));
  for (const availability of ["OPEN", "PAUSED", "CLOSED"]) {
    const c = {
      availability,
      disciplineKey: "aikido",
      fieldPolicy,
    } as PortalConfig;
    if (availability === "CLOSED")
      assert.throws(() => requireOperational(c), {
        code: "UNSUPPORTED_CONFIGURATION",
      });
    else requireOperational(c);
  }
});

test("a declaration has exactly the assigned alias and no personal fields", () => {
  const sample: RegistrationDeclaration = {
    displayName: "Aikido 0712345678",
    clubId: id(),
    preferredGroupId: null,
    adultAttestation: true,
    blockId: id(),
    noticeVersion: 1,
    contactEmail: null,
    experienceText: null,
    personalEquipment: [],
  };
  onlySynthetic(sample, sample.displayName);
  for (const bad of [
    { contactEmail: "anonymous@example.invalid" },
    { experienceText: "test" },
    { displayName: "Another name" },
    {
      personalEquipment: [
        { kind: "jo" as const, quantity: 1, otherLabel: null },
      ],
    },
  ]) {
    assert.throws(
      () => onlySynthetic({ ...sample, ...bad }, sample.displayName),
      { code: "SYNTHETIC_ONLY" },
    );
  }
});

test("bounded reads share slots without queuing a write, losing order or retrying", async () => {
  const take = admission(1, 4, 2);
  let release!: () => void;
  const first = take(
    () =>
      new Promise<void>((r) => {
        release = r;
      }),
  );
  const order: number[] = [];
  const one = take(async () => {
    order.push(1);
    throw Error("read interrupted");
  }, true);
  const two = take(async () => {
    order.push(2);
  }, true);
  await assert.rejects(
    take(async () => assert.fail(), true),
    { code: "RATE_LIMITED" },
  );
  await assert.rejects(
    take(async () => assert.fail()),
    { code: "RATE_LIMITED" },
  );
  assert.equal(order.length, 0);
  release();
  await Promise.all([first, assert.rejects(one, /read interrupted/), two]);
  await take(async () => order.push(3));
  assert.deepEqual(order, [1, 2, 3]);
  await assert.rejects(
    take(async () => assert.fail()),
    { code: "RATE_LIMITED" },
  );
});
test("waiting reads expire without database work and return the slot", async () => {
  const take = admission(1, 5, 1, 25);
  let release!: () => void;
  const first = take(
    () =>
      new Promise<void>((r) => {
        release = r;
      }),
  );
  let called = 0;
  await assert.rejects(
    take(async () => called++, true),
    { code: "RATE_LIMITED" },
  );
  release();
  await first;
  assert.equal(await take(async () => 17), 17);
  assert.equal(called, 0);
});
