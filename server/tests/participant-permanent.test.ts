// SPDX-License-Identifier: GPL-3.0-only
// Pure policy tests. No listener, connection URL, credentials or network.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { portalMode } from "../src/participant-portal/profile.ts";
import {
  createHostedPortal,
  admission,
  currentContract,
  hostedNotice,
} from "../src/participant-portal/hosted.ts";
import {
  credentialDigest,
  newPrivateSecret,
  participantCookie,
  sessionCookie,
} from "../src/participant-portal/access.ts";
import {
  supported,
  requireMinimalDeclaration,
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
  mode: "D3_PERMANENT" as const,
  source: "unreleased-test",
  commit: "unreleased-test",
};
const enabled = { BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "true" };
const staging = {
  NODE_ENV: "production",
  BUDOGRAPH_DEPLOYMENT_ENV: "staging",
  ...enabled,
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

test("D3 requires the exact release path and forbids every retired setting", () => {
  const d3 = { ...staging, RENDER: "true", IS_PULL_REQUEST: "false" };
  assert.equal(portalMode(d3), "D3_PERMANENT");
  assert.equal(portalMode({ ...enabled, HOST: "127.0.0.1" }), "LOCAL");
  assert.throws(() => assertCleanDeployment(d3));
  for (const bad of [
    staging,
    { ...d3, IS_PULL_REQUEST: "true" },
    { ...d3, VERCEL: "1" },
    { ...d3, TRUSTED_PROXY_IPS: "127.0.0.1" },
    { ...d3, BUDOGRAPH_PORTAL_WINDOW: "" },
    { ...d3, BUDOGRAPH_PORTAL_PROFILE: "d3-aikido-synthetic-v1" },
    { ...d3, BUDOGRAPH_PORTAL_TEST: "true" },
    { ...d3, BUDOGRAPH_PARTICIPANT_PORTAL_MODE: "test" },
    { ...enabled, NODE_ENV: "production" },
    { ...enabled, HOST: "0.0.0.0" },
    { ...enabled, RENDER_SERVICE_ID: "unknown" },
    { ...enabled, VERCEL_ENV: "preview" },
    {
      BUDOGRAPH_PARTICIPANT_PORTAL_ENABLED: "false",
      BUDOGRAPH_PORTAL_WINDOW: "old",
    },
  ])
    assert.equal(portalMode(bad), null);
  assert.throws(
    () =>
      createHostedPortal(
        { ...release, origin: "https://another.invalid" },
        key(),
      ),
    no,
  );
  assert.throws(
    () => createHostedPortal({ ...release, mode: "OFF" }, key()),
    no,
  );
});

test("permanent personal code domain survives new builds but not event, purpose or HMAC changes", async () => {
  const k = key(),
    event = id(),
    other = id(),
    secret = newPrivateSecret(),
    portal = createHostedPortal(release, k);
  const grant = { event, actor: null, intent: "read" as const };
  const get = (p: typeof portal, e: string) =>
    p.run({ ...grant, event: e }, async () => p.digest("CODE", e, secret));
  const digest = await get(portal, event);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(
    digest,
    await get(
      createHostedPortal({ ...release, commit: "next-build" }, k),
      event,
    ),
  );
  assert.notEqual(digest, credentialDigest("CODE", event, secret));
  assert.notEqual(digest, await get(portal, other));
  assert.notEqual(digest, await get(createHostedPortal(release, key()), event));
  await portal.run(grant, async () => {
    assert.notEqual(digest, portal.digest("SESSION", event, secret));
    assert.throws(() => portal.digest("CODE", other, secret), {
      code: "NOT_FOUND",
    });
    assert.throws(() => portal.digest("CODE", event, secret + "="), {
      code: "ACCESS_UNAVAILABLE",
    });
  });
  assert.throws(() => portal.digest("CODE", event, secret), no);
});

test("concurrent event scopes are isolated, fail closed outside a request and do not inherit an issuer", async () => {
  const portal = createHostedPortal(release, key()),
    secret = newPrivateSecret();
  const values = await Promise.all(
    Array.from({ length: 16 }, async () => {
      const event = id();
      return portal.run({ event, actor: null, intent: "read" }, async () => {
        await new Promise((resolve) => setImmediate(resolve));
        return portal.digest("SESSION", event, secret);
      });
    }),
  );
  assert.equal(new Set(values).size, 16);
  assert.throws(() => portal.requestId(id(), id()), no);
});

test("cookie is host only and secure, duplicate values are not credentials", () => {
  const secret = newPrivateSecret(),
    full = sessionCookie(secret, 1800);
  assert(
    full.includes("; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=1800"),
  );
  assert(!full.includes("Domain="));
  const pair = full.split(";")[0]!;
  assert.equal(participantCookie("x=1; " + pair), secret);
  assert.equal(participantCookie(pair + "; " + pair), null);
  assert.equal(participantCookie("__Host-bg_pilot=old"), null);
});

test("current contract requires a nonempty notice and its server edition", () => {
  for (const item of [
    null,
    undefined,
    "",
    "Historical notice",
    hostedNotice,
    hostedNotice + "  ",
  ])
    assert(!currentContract(item));
  assert(currentContract(hostedNotice + "Event-specific notice"));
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

test("an adult declaration accepts a participant name but no contact or equipment data", () => {
  const sample: RegistrationDeclaration = {
    displayName: "Fictional adult",
    clubId: id(),
    preferredGroupId: null,
    adultAttestation: true,
    blockId: id(),
    noticeVersion: 1,
    contactEmail: null,
    experienceText: null,
    personalEquipment: [],
  };
  requireMinimalDeclaration(sample);
  for (const bad of [
    { contactEmail: "anonymous@example.invalid" },
    { experienceText: "test" },
    {
      personalEquipment: [
        { kind: "jo" as const, quantity: 1, otherLabel: null },
      ],
    },
  ]) {
    assert.throws(() => requireMinimalDeclaration({ ...sample, ...bad }), {
      code: "UNSUPPORTED_FIELDS",
    });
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
