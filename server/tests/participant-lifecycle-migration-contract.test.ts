// SPDX-License-Identifier: GPL-3.0-only
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, cp, writeFile, unlink } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { openLifecycleDisposable, seedParticipation, noteSensitive } from "./helpers/participant-lifecycle-disposable.ts";
import { readProductionContract } from "../src/db/production-contract.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { runMigrationFiles, type MigrationPool } from "../src/db/migrations.ts";
import { verifyProductionCatalog } from "../src/db/production-catalog.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { STAGING } from "../src/staging/target.ts";
const directory=resolve("server/migrations");
const hash=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
async function gate(t:TestContext,title:string,work:()=>Promise<void>){let passed=false;await t.test(title,async()=>{await work();passed=true;});assert.equal(passed,true,"STOP after failed mandatory gate; no subsequent acceptance operation");}
test("S01 v7/24 genuine owned fresh-prefix-catalog-rollback contract",async t=>{
 const control=JSON.parse(await readFile(process.env.NOIT03B2C1_CONTROL!,"utf8")) as {name:string;runtimeRoot:string};
 const db=await openLifecycleDisposable();
 try{
  const match=/^(fresh|prefix(16|17|18|19|20|21|22|23))-(production|staging)$/.exec(db.profile.caseName);assert.ok(match,"Only a positively owned fresh/prefix case is authorized");
  const prefix=match[1]==="fresh"?0:Number(match[2]),environment=match[3] as "production"|"staging";
  const contract=await readProductionContract(directory);
  const identity=environment==="staging"?{databaseId:STAGING.databaseId,projectRef:STAGING.projectRef,environment:"staging" as const}:db.identity;
  await gate(t,"exact v7/24 distribution, accepted SQL prefix and physical role isolation",async()=>{
   assert.equal(contract.manifest.contractVersion,7);assert.equal(contract.files.length,24);assert.equal(contract.profile.targetVersion,"0024");assert.deepEqual(contract.profile.upgradePrefixes,[16,17,18,19,20,21,22,23,24]);
   assert.equal(contract.files[23]!.checksum,"a0c9c9718f9c821b7ea444006f8bab9d1ebc3fbc120cb82df5e281619eecf118");
   const before=JSON.parse(await readFile("C:/NOIT/budograph-noit-2027/NOIT-03D-1B/owner-approved-27-path-resume-v3/runtime/baseline-seal/server/migrations/production-manifest.json","utf8")) as typeof contract.manifest;
   assert.deepEqual(contract.manifest.pins.slice(0,23),before.pins);assert.deepEqual(contract.manifest.migrationCatalogs["0023"],before.catalogs);
   const c=await db.migrator.connect();try{
    const who=(await c.query("SELECT current_user role,session_user session,current_database() db")).rows[0]!;assert.equal(who.role,"budograph_migrator");assert.equal(who.session,"postgres");assert.equal(who.db,"postgres");
    assert.equal((await c.query("SELECT to_regclass('public.schema_migrations') history")).rows[0]!.history,null,"Never repurpose existing schemas or preserved fixtures");
    const role=(await c.query("SELECT rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls,rolconnlimit FROM pg_roles WHERE rolname='budograph_runtime'")).rows[0]!;
    for(const field of ["rolsuper","rolinherit","rolcreaterole","rolcreatedb","rolreplication","rolbypassrls"])assert.equal(role[field],false);assert.equal(role.rolconnlimit,4);
   }finally{c.release();}
  });
  await gate(t,"wrong, missing, mismatched and self-consistently repinned distributions refuse",async()=>{
   for(const kind of ["missing","wrong-environment","mismatch","repin24","repin23","extra"]){
    const root=join(control.runtimeRoot,"migration-negative",randomUUID());await mkdir(root,{recursive:true});await cp(directory,root,{recursive:true});
    const path=join(root,"production-manifest.json"),m=JSON.parse(await readFile(path,"utf8")) as typeof contract.manifest;
    if(kind==="missing")await unlink(join(root,m.catalogs.production.file));
    else if(kind==="wrong-environment")m.catalogs.production={...m.catalogs.staging};
    else if(kind==="mismatch")await writeFile(join(root,m.catalogs.production.file),"{}\n");
    else if(kind==="extra")await writeFile(join(root,"0025_unapproved.sql"),"SELECT 1;\n");
    else{const pin=m.pins[kind==="repin24"?23:22]!,p=join(root,pin.name),changed=Buffer.concat([await readFile(p),Buffer.from("\n-- independent tamper fixture\n")]);await writeFile(p,changed);pin.checksum=hash(changed);}
    await writeFile(path,JSON.stringify(m,null,2)+"\n");await assert.rejects(readProductionContract(root));
   }
  });
  let legacy:Awaited<ReturnType<typeof seedParticipation>>|undefined;
  await gate(t,"genuine clean installation or exact supported historical prefix",async()=>{
   if(prefix===0)assert.deepEqual(await runProductionMigrations(db.migrator,directory,"fresh"),{applied:24,alreadyApplied:0});
   else assert.deepEqual(await runMigrationFiles(db.migrator,contract.files.slice(0,prefix)),{applied:prefix,alreadyApplied:0});
   const c=await db.migrator.connect();try{
    if(environment==="staging")await c.query("ALTER TABLE budograph_private.environment_identity DROP CONSTRAINT environment_identity_environment_check, ADD CONSTRAINT environment_identity_environment_check CHECK(environment='staging')");
    await c.query("INSERT INTO budograph_private.environment_identity(singleton,database_id,environment,project_ref) VALUES(true,$1,$2,$3)",[identity.databaseId,environment,identity.projectRef]);
    await verifyProductionCatalog(c,prefix===0?contract.catalogs[environment]:contract.migrationCatalogs[String(prefix).padStart(4,"0")]![environment]);
   }finally{c.release();}
   if(prefix===23){
    legacy=await seedParticipation(db);await noteSensitive(legacy.user.id,legacy.user.email,...legacy.entries.flatMap(x=>[x.secret,x.code]));
    const p=await legacy.service.participation.preview(legacy.user,legacy.event,{});await noteSensitive(p.token);assert.equal(p.acceptable,true);
    await legacy.service.participation.cutover(legacy.user,legacy.event,{operationKey:randomUUID(),token:p.token,rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true});
   }
  });
  if(prefix===23)await gate(t,"injected failure after SQL24 DDL rolls back exact v6 catalog and legacy participation",async()=>{
   const original=contract.files[23]!,sql=original.sql+"\nCREATE TABLE public.independent_rollback_marker(id integer);\nSELECT 1/0;\n",failed={...original,sql,checksum:hash(sql)};let reached=false,code:string|undefined,rollbacks=0;
   const observed={async connect(){const c=await db.migrator.connect();return {async query(text:string,values?:unknown[]){try{if(text===sql)reached=true;const r=await c.query(text,values);if(text==="ROLLBACK")rollbacks++;return r;}catch(e){if(text===sql)code=(e as {code?:string}).code;throw e;}},on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)};}} satisfies MigrationPool;
   await assert.rejects(runMigrationFiles(observed,[...contract.files.slice(0,23),failed]));assert.equal(reached,true);assert.equal(code,"22012");assert.equal(rollbacks,1);
   const c=await db.migrator.connect();try{
    const r=(await c.query("SELECT (SELECT count(*) FROM public.schema_migrations)::int n,to_regclass('public.portal_native_gate') gate,to_regclass('public.independent_rollback_marker') marker")).rows[0]!;assert.equal(r.n,23);assert.equal(r.gate,null);assert.equal(r.marker,null);await verifyProductionCatalog(c,contract.migrationCatalogs["0023"]![environment]);
    assert.equal((await c.query("SELECT count(*)::int n FROM public.portal_person WHERE event_id=$1 AND status='ACTIVE'",[legacy!.event])).rows[0]!.n,16);
   }finally{c.release();}
  });
  await gate(t,"canonical upgrade, guarded legacy backfill and exact target repeatability",async()=>{
   if(prefix>0)assert.deepEqual(await runProductionMigrations(db.migrator,directory,"upgrade",identity),{applied:24-prefix,alreadyApplied:prefix});
   assert.deepEqual(await runProductionMigrations(db.migrator,directory,"upgrade",identity),{applied:0,alreadyApplied:24});
   assert.deepEqual(await verifyProductionSchema(db.runtime,directory,environment),{recognized:24,applied:24});
   if(legacy){const c=await db.migrator.connect();try{const r=(await c.query("SELECT g.state,e.basis,p.revision FROM public.portal_native_gate g JOIN public.portal_native_evaluation e ON e.event_id=g.event_id AND e.id=g.evaluation_id JOIN public.seminar_program p ON p.event_id=g.event_id WHERE g.event_id=$1",[legacy.event])).rows[0]!;assert.equal(r.state,"VALID");assert.equal(r.basis,"GUARDED_V6_CUTOVER");assert.equal(r.revision,2);}finally{c.release();}}
  });
  await gate(t,"runtime ACL/RLS and current readiness survive rejected drift transactions",async()=>{
   const c=await db.migrator.connect();try{
    for(const table of ["public.portal_native_gate","public.portal_native_evaluation","budograph_private.portal_lifecycle_write"]){
     assert.equal((await c.query("SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass",[table])).rows[0]!.relrowsecurity,true);
     for(const role of ["budograph_runtime","anon","authenticated","service_role"])assert.equal((await c.query("SELECT has_table_privilege($1,$2,'INSERT,UPDATE,DELETE,TRUNCATE') writes",[role,table])).rows[0]!.writes,false);
    }
    for(const sql of ["ALTER TABLE public.portal_native_gate ADD COLUMN independent_drift integer","ALTER TABLE public.task DISABLE TRIGGER portal_derived_writer_v6","GRANT SELECT ON public.portal_native_gate TO budograph_runtime"]){
     await c.query("BEGIN");try{await c.query(sql);await assert.rejects(verifyProductionCatalog(c,contract.catalogs[environment]));}finally{await c.query("ROLLBACK");}await verifyProductionCatalog(c,contract.catalogs[environment]);
    }
   }finally{c.release();}
   assert.deepEqual(await verifyProductionSchema(db.runtime,directory,environment),{recognized:24,applied:24});
  });
  await writeFile(join(dirname(process.env.NOIT03B2C1_CONTROL!),"migration-case.json"),JSON.stringify({case:db.profile.caseName,prefix,environment,target:24,contractVersion:7,physicalSystemIdentifier:db.profile.systemIdentifier,verdict:"PASS",injectedRollback:prefix===23,legacyBackfill:prefix===23,sourceSQLUnchanged:true},null,2)+"\n",{flag:"wx"});
 }finally{await db.close();}
});
