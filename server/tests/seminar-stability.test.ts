import assert from "node:assert/strict";
import test from "node:test";
import { createSeminarService } from "../src/seminar/service.ts";
import { emptyProgram } from "../src/seminar/model.ts";
import type { TransactionClient } from "../src/db/transaction.ts";
const eventId = "00000000-0000-4000-8000-000000000001";
const user = {id:"synthetic",name:"Synthetic",email:"synthetic@example.invalid"};

test("seminar read retains shared authorization lock order and projects only after lease release", async () => {
  const statements: string[] = [];
  let released = false, projected = false;
  const program = emptyProgram();
  // The domain consumes program collections during projection. An accessor
  // independently observes that computation cannot run in the locked section.
  Object.defineProperty(program, "instructors", {get() {
    assert.equal(released, true); projected = true; return [];
  }});
  const client: TransactionClient = {
    async query(text) {
      statements.push(text);
      if (text.includes("FROM public.event WHERE")) return {rows:[{id:eventId,name:"Synthetic",start_date:"2030-02-13",end_date:"2030-02-13",timezone:"Europe/Sofia",archived_at:null,version:1}]};
      if (text.includes("FROM public.event_member m")) return {rows:[{id:eventId,access_role:"ORGANIZER"}]};
      if (text.includes("SELECT revision,document")) return {rows:[{revision:1,document:program}]};
      return {rows:[]};
    },
    on() {}, removeListener() {}, release() { released = true; },
  };
  const result = await createSeminarService({connect:async()=>client}).read(user,eventId);
  assert.equal(result.enabled, true); assert.equal(projected, true);
  assert.match(statements.find(x=>x.includes("FROM public.event WHERE"))!, /FOR SHARE$/);
  assert.match(statements.find(x=>x.includes("SELECT revision,document"))!, /FOR SHARE$/);
  assert.ok(statements.findIndex(x=>x.includes("FROM public.event WHERE")) < statements.findIndex(x=>x.includes("FROM public.event_member m")));
  assert.equal(statements.at(-1), "COMMIT");
  assert.equal(statements.some(x=>/^(INSERT|UPDATE|DELETE)/.test(x)), false);
});

test("seminar writes retain exclusive Event and program gates and rollback forbidden actors", async () => {
  const sql: string[] = []; let released = 0;
  const client: TransactionClient = {async query(text) {
    sql.push(text);
    if(text.includes("FROM public.event WHERE")) return {rows:[{id:eventId,archived_at:null}]};
    if(text.includes("FROM public.event_member m")) return {rows:[{id:eventId,access_role:"MEMBER"}]};
    return {rows:[]};
  },on(){},removeListener(){},release(){released++;}};
  await assert.rejects(createSeminarService({connect:async()=>client}).enable(user,eventId,{}));
  assert.match(sql.find(x=>x.includes("FROM public.event WHERE"))!, /FOR UPDATE$/);
  assert.equal(sql.at(-1), "ROLLBACK");assert.equal(released, 1);
  assert.equal(sql.some(x=>/^(INSERT|UPDATE|DELETE)/.test(x)),false);
});
