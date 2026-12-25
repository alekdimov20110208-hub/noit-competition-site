import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createEventReadService } from "../src/events/service.ts";
import { createApp } from "../src/app.ts";
import { UnauthorizedError } from "../src/auth/session.ts";
import { PortalError } from "../src/participant-portal/contracts.ts";
import type { ParticipantPortalService } from "../src/participant-portal/service.ts";
import type { AuthIntegration } from "../src/routes/auth.ts";

const user = {
  id: "synthetic-identity",
  name: "Synthetic",
  email: "synthetic@example.invalid",
};
const row = {
  id: randomUUID(),
  name: "Synthetic event",
  start_date: "2026-10-04",
  end_date: "2026-10-05",
  timezone: "Europe/Sofia",
  archived_at: null,
  member_id: randomUUID(),
  access_role: "MEMBER",
  version: 1,
  created_at: new Date("2026-10-03T08:00:00Z"),
  updated_at: new Date("2026-10-03T08:00:00Z"),
};

test("Event list authenticates first, parameterizes user and projects calendar dates/membership only", async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const service = createEventReadService({
    query: async (sql, values) => {
      calls.push({ sql, values });
      return { rows: [{ ...row, secret: "SYNTHETIC_INTERNAL" }] };
    },
  });
  await assert.rejects(
    service.list(null as unknown as typeof user),
    UnauthorizedError,
  );
  assert.equal(calls.length, 0);
  const [event] = await service.list(user);
  assert.deepEqual(event, {
    id: row.id,
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date,
    timezone: row.timezone,
    archived: false,
    version: 1,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    membership: { id: row.member_id, accessRole: "MEMBER" },
  });
  assert.deepEqual(calls[0]?.values, [user.id]);
  assert.match(calls[0]!.sql, /member\.active = TRUE/);
  assert.match(
    calls[0]!.sql,
    /member\.deactivated_at IS NULL AND identity\.active = TRUE/,
  );
  assert.match(calls[0]!.sql, /ORDER BY event\.start_date, event\.id/);
  assert.match(calls[0]!.sql, /to_char\(event\.start_date, 'YYYY-MM-DD'\)/);
});

test("Event HTTP read has safe unauthenticated, empty and backend-failure responses with no-store", async (t) => {
  let signedIn = false,
    fail = false,
    queries = 0;
  const app = createApp({
    checkDatabase: async () => {},
    authentication: {
      baseURL: "http://127.0.0.1:3001",
      auth: {
        handler: async () => new Response(),
        api: {
          getSession: async () =>
            signedIn ? { user: { ...user, active: true } } : null,
        },
      },
    },
    events: createEventReadService({
      query: async () => {
        queries++;
        if (fail) throw new Error("SYNTHETIC_DATABASE_DETAIL");
        return { rows: [] };
      },
    }),
  });
  t.after(() => app.close());
  const absent = await app.inject({ method: "GET", url: "/api/events" });
  assert.equal(absent.statusCode, 401);
  assert.equal(queries, 0);
  assert.equal(absent.headers["cache-control"], "no-store");
  signedIn = true;
  const empty = await app.inject({ method: "GET", url: "/api/events" });
  assert.deepEqual(empty.json(), { events: [] });
  assert.equal(empty.headers["cache-control"], "no-store");
  fail = true;
  const failed = await app.inject({ method: "GET", url: "/api/events" });
  assert.equal(failed.statusCode, 500);
  assert.doesNotMatch(failed.body, /SYNTHETIC_DATABASE_DETAIL/);
});

test("participant navigation metadata reuses current Event and Program authority without exposing configuration",async t=>{
 let signedIn=true,active=true,role="ORGANIZER",archived=false,program=true,unavailable=false,navigationReads=0;
 const authentication={baseURL:"https://127.0.0.1:55602",auth:{handler:async()=>new Response(),api:{getSession:async()=>signedIn?{user:{...user,active}}:null}}} as AuthIntegration;
 const events=createEventReadService({query:async()=>({rows:[{...row,seminar_enabled:true,access_role:role,archived_at:archived?new Date():null}]})});
 const service={adminConfiguration:async()=>{throw new Error("Navigation must not load a full configuration");},navigation:async()=>{navigationReads++;if(!program)throw new PortalError(403,"ORGANIZER_REQUIRED");if(unavailable)throw new PortalError(503,"CONTROLS_UNAVAILABLE");return {privateConfiguration:"SYNTHETIC_PRIVATE"};}} as unknown as ParticipantPortalService;
 const app=createApp({checkDatabase:async()=>{},authentication,events,participantPortal:{origin:authentication.baseURL,service}});t.after(()=>app.close());
 const url=`/api/events/${row.id}/participant-portal/navigation`;
 const enabled=await app.inject({url});assert.equal(enabled.statusCode,200);assert.deepEqual(enabled.json(),{eventId:row.id,available:true});assert.equal(enabled.headers["cache-control"],"no-store");assert.equal(enabled.headers["referrer-policy"],"no-referrer");assert.doesNotMatch(enabled.body,/SYNTHETIC_PRIVATE|privateConfiguration/);
 assert.equal(navigationReads,1);const reads=navigationReads;role="MEMBER";assert.deepEqual((await app.inject({url})).json(),{eventId:row.id,available:false});role="ORGANIZER";archived=true;assert.equal((await app.inject({url})).json().available,false);archived=false;assert.equal(navigationReads,reads);
 program=false;assert.deepEqual((await app.inject({url})).json(),{eventId:row.id,available:false,reason:"PERMISSION"});program=true;
 assert.equal((await app.inject({url:`/api/events/${randomUUID()}/participant-portal/navigation`})).statusCode,404);
 assert.equal((await app.inject({url:url+"?available=true"})).statusCode,400);assert.equal((await app.inject({url:"/api/events/invalid/participant-portal/navigation"})).statusCode,400);
 signedIn=false;assert.equal((await app.inject({url})).statusCode,401);signedIn=true;active=false;assert.equal((await app.inject({url})).statusCode,401);active=true;
 unavailable=true;assert.equal((await app.inject({url})).statusCode,503);
});

test("disabled portal navigation stays false while business routes remain absent",async t=>{
 const authentication={baseURL:"https://127.0.0.1:55602",auth:{handler:async()=>new Response(),api:{getSession:async()=>({user:{...user,active:true}})}}} as AuthIntegration;
 const events=createEventReadService({query:async()=>({rows:[{...row,access_role:"ORGANIZER"}]})});
 const app=createApp({checkDatabase:async()=>{},authentication,events});t.after(()=>app.close());
 const base=`/api/events/${row.id}/participant-portal`;
 assert.deepEqual((await app.inject({url:base+"/navigation"})).json(),{eventId:row.id,available:false});
 assert.equal((await app.inject({url:base+"/admin/requests"})).statusCode,404);
 assert.equal((await app.inject({url:base+"/admin/config"})).statusCode,404);
});
