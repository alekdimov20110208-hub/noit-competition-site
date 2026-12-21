// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { openDisposable,seedPortalFixture,legacySnapshot } from "./helpers/participant-portal-access-disposable.ts";
import { createParticipantPortalService } from "../src/participant-portal/service.ts";

test("restricted runtime performs private INITIAL intake, idempotency and closure without canonical effects",async()=>{
  const db=await openDisposable();
  try{
    const f=await seedPortalFixture(db),service=createParticipantPortalService(db.runtime,{publicAppUrl:"https://127.0.0.1:55602",hmacKey:randomBytes(32).toString("base64"),trustedNetwork:true});
    await assert.rejects(service.publicInformation(f.event),{code:"NOT_FOUND"});
    const saved=await service.configure(f.user,f.event,f.configuration);
    assert.equal(saved.availability,"CLOSED");assert.equal(saved.publicEntryEnabled,false);
    await assert.rejects(service.publicInformation(f.event),{code:"NOT_FOUND"});
    const opened=await service.setAvailability(f.user,f.event,{expectedConfigVersion:saved.configVersion,availability:"OPEN",operationKey:randomUUID()});
    const before=await legacySnapshot(db);
    const publicInfo=await service.publicInformation(f.event);
    assert.equal(publicInfo.canStart,true);assert.equal(JSON.stringify(publicInfo).includes("expectedHeadcount"),false);
    const start=await service.start(f.event,{expectedConfigVersion:opened.configVersion},"192.0.2.10");
    assert.equal(start.body.workflow,"DRAFT");
    const input={expectedRequestVersion:start.body.requestVersion,expectedConfigVersion:opened.configVersion,privateCodeSaved:true,declaration:f.declaration(opened.configVersion),operationKey:randomUUID()};
    const outcomes=await Promise.all([service.submit(f.event,start.sessionSecret,input),service.submit(f.event,start.sessionSecret,input)]);
    assert.equal(outcomes.filter(x=>!x.replayed).length,1);assert.equal(outcomes.every(x=>x.revision===1&&x.workflow==="PENDING"),true);
    await assert.rejects(service.submit(f.event,start.sessionSecret,{...input,declaration:{...input.declaration,displayName:"Other synthetic intent"}}),{code:"IDEMPOTENCY_CONFLICT"});
    const status=await service.self(f.event,start.sessionSecret);assert.equal(status.workflow,"PENDING");assert.equal(status.latestRevision,1);
    const closed=await service.setAvailability(f.user,f.event,{expectedConfigVersion:opened.configVersion,availability:"CLOSED",operationKey:randomUUID()});
    assert.equal(closed.availability,"CLOSED");
    const replay=await service.submit(f.event,start.sessionSecret,input);assert.equal(replay.replayed,true);
    const receipt=await service.operation(f.event,start.sessionSecret,null,"INITIAL",input.operationKey);assert.equal(receipt.outcome,"COMMITTED");
    assert.equal((await service.operation(f.event,start.sessionSecret,null,"INITIAL",randomUUID())).outcome,"UNKNOWN");
    assert.equal((await service.exchange(f.event,{code:start.body.privateCode},"192.0.2.11")).body.requestId,start.body.requestId);
    const c=await db.migrator.connect();
    try{
      assert.equal((await c.query("SELECT count(*)::int n FROM public.portal_registration_revision WHERE event_id=$1",[f.event])).rows[0]?.n,1);
      assert.equal((await c.query("SELECT count(*)::int n FROM public.portal_command WHERE event_id=$1",[f.event])).rows[0]?.n,1);
      const rows=(await c.query("SELECT to_jsonb(a) value FROM public.portal_access a WHERE a.event_id=$1",[f.event])).rows;
      assert.equal(JSON.stringify(rows).includes(start.body.privateCode),false);assert.equal(JSON.stringify(rows).includes(start.sessionSecret),false);
      assert.equal((await c.query("SELECT attendance_mode,attendance_epoch FROM public.portal_event_state WHERE event_id=$1",[f.event])).rows[0]?.attendance_mode,"MANUAL");
    }finally{c.release();}
    assert.deepEqual(await legacySnapshot(db),before);
  }finally{await db.close();}
});

test("new INITIAL rejects paused/closed drafts, incompatible and forged declarations, stale Program and unauthorized configuration",async()=>{
  const db=await openDisposable();
  try{
    const f=await seedPortalFixture(db),other=await seedPortalFixture(db),service=createParticipantPortalService(db.runtime,{publicAppUrl:"https://127.0.0.1:55602",hmacKey:randomBytes(32).toString("base64"),trustedNetwork:true});
    await assert.rejects(service.configure(other.user,f.event,f.configuration),{code:"ORGANIZER_REQUIRED"});
    const saved=await service.configure(f.user,f.event,f.configuration),opened=await service.setAvailability(f.user,f.event,{expectedConfigVersion:saved.configVersion,availability:"OPEN",operationKey:randomUUID()});
    const start=await service.start(f.event,{expectedConfigVersion:opened.configVersion},"192.0.2.20");
    const input={expectedRequestVersion:1,expectedConfigVersion:opened.configVersion,privateCodeSaved:true,declaration:f.declaration(opened.configVersion),operationKey:randomUUID()};
    for(const declaration of [{...input.declaration,adultAttestation:false},{...input.declaration,preferredGroupId:f.groupB},{...input.declaration,blockId:other.block},{...input.declaration,noticeVersion:1},{...input.declaration,actor:"ORGANIZER"}])
      await assert.rejects(service.submit(f.event,start.sessionSecret,{...input,declaration,operationKey:randomUUID()}));
    const paused=await service.setAvailability(f.user,f.event,{expectedConfigVersion:opened.configVersion,availability:"PAUSED",operationKey:randomUUID()});
    await assert.rejects(service.submit(f.event,start.sessionSecret,{...input,expectedConfigVersion:paused.configVersion,declaration:f.declaration(paused.configVersion)}),{code:"REGISTRATION_PAUSED"});
    assert.equal((await service.self(f.event,start.sessionSecret)).workflow,"DRAFT");
    const reopened=await service.setAvailability(f.user,f.event,{expectedConfigVersion:paused.configVersion,availability:"OPEN",operationKey:randomUUID()});
    const c=await db.migrator.connect();try{await c.query("UPDATE public.seminar_program SET revision=revision+1 WHERE event_id=$1",[f.event]);}finally{c.release();}
    assert.equal((await service.publicInformation(f.event)).canStart,false);
    await assert.rejects(service.submit(f.event,start.sessionSecret,{...input,expectedConfigVersion:reopened.configVersion,declaration:f.declaration(reopened.configVersion)}),{code:"CONFIG_REFRESH_REQUIRED"});
    const runtime=await db.runtime.connect();try{
      for(const table of ["portal_event_state","portal_registration","portal_registration_revision","portal_command","portal_access","portal_control_command"])
        await assert.rejects(runtime.query("DELETE FROM public."+table+" WHERE false"),{code:"42501"});
    }finally{runtime.release();}
  }finally{await db.close();}
});
