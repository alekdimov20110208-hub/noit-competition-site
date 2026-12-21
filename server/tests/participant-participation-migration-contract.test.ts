// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFile,mkdir,cp,writeFile } from "node:fs/promises";
import { resolve,join } from "node:path";
import { createHash,randomUUID } from "node:crypto";
import { openDisposable,seedParticipation } from "./helpers/participant-participation-disposable.ts";
import { readProductionContract } from "../src/db/production-contract.ts";
import { verifyProductionCatalog } from "../src/db/production-catalog.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";

const directory=resolve("C:/NOIT/budograph-next/server/migrations");
const evidence=resolve("C:/NOIT/budograph-noit-2027/NOIT-03D-1A/evidence");
const hash=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
test("03D.1A exact schema, immutable prefix and physical withdrawal reserve",async t=>{
 const db=await openDisposable(),contract=await readProductionContract(directory);
 try{
  await t.test("v6/23 preserves original 0001-0022 and catalog bytes",async()=>{
   assert.equal(contract.manifest.contractVersion,6);assert.deepEqual(contract.profile.upgradePrefixes,[16,17,18,19,20,21,22,23]);
   const original=JSON.parse(await readFile(join(evidence,"original-production-manifest-v5.json"),"utf8"));
   assert.deepEqual(contract.manifest.pins.slice(0,22),original.pins);
   const before=JSON.parse(await readFile(join(evidence,"preflight-plan.json"),"utf8"));
   for(const [path,expected]of Object.entries(before.oldMigrationFiles)){
    if(path==="server/migrations/production-manifest.json")continue;
    assert.equal(hash(await readFile(resolve("C:/NOIT/budograph-next",path))),expected);
   }
  });
  await t.test("self-consistent SQL/catalog repins, rename, extra and missing migration refuse",async()=>{
   const preparation=JSON.parse(await readFile(join(evidence,"owned-runtime.json"),"utf8"));
   for(const kind of ["old-sql","new-sql","old-catalog","new-catalog","rename","extra","missing"]){
    const root=join(preparation.ownedRoot,"migration-negative-fixtures",randomUUID());await mkdir(root,{recursive:true});await cp(directory,root,{recursive:true});
    const manifestPath=join(root,"production-manifest.json"),m=JSON.parse(await readFile(manifestPath,"utf8"));
    if(kind==="old-sql"||kind==="new-sql"){
     const pin=m.pins[kind==="old-sql"?0:22],p=join(root,pin.name),changed=Buffer.concat([await readFile(p),Buffer.from("\n-- Synthetic invalid repin\n")]);
     await writeFile(p,changed);pin.checksum=hash(changed);
    }else if(kind==="old-catalog"||kind==="new-catalog"){
     const pin=kind==="old-catalog"?m.migrationCatalogs["0022"].production:m.catalogs.production,p=join(root,pin.file);
     const changed=Buffer.concat([await readFile(p),Buffer.from("\n")]);await writeFile(p,changed);pin.sha256=hash(changed);
    }else if(kind==="rename"){const {rename}=await import("node:fs/promises");await rename(join(root,m.pins[22].name),join(root,"0023_synthetic_renamed.sql"));m.pins[22].name="0023_synthetic_renamed.sql";}
    else if(kind==="extra")await writeFile(join(root,"0024_synthetic_extra.sql"),"SELECT 1;\n");
    else {const {unlink}=await import("node:fs/promises");await unlink(join(root,m.pins[22].name));}
    await writeFile(manifestPath,JSON.stringify(m,null,2)+"\n");await assert.rejects(readProductionContract(root));
   }
  });
  await t.test("real catalog missing/renamed/extra/ACL/disabled-trigger drift refuses and rolls back",async()=>{
   const c=await db.migrator.connect();try{
    for(const sql of [
     "ALTER TABLE public.portal_person ADD COLUMN synthetic_unapproved integer",
     "ALTER TABLE public.portal_person RENAME TO synthetic_renamed_person",
     "DROP INDEX public.portal_person_active_group",
     "ALTER TABLE public.task DISABLE TRIGGER portal_derived_writer_v6",
     "GRANT SELECT ON public.portal_person TO budograph_runtime",
     "DROP FUNCTION budograph_private.portal_cutover(uuid,text,uuid,text,text,jsonb,boolean,boolean)",
    ]){
     await c.query("BEGIN");try{await c.query(sql);await assert.rejects(verifyProductionCatalog(c,contract.catalogs.production));}finally{await c.query("ROLLBACK");}
     await verifyProductionCatalog(c,contract.catalogs.production);
    }
   }finally{c.release();}
  });
  await t.test("32 ordinary revisions, rejected ordinary 33, first reserved withdrawal 33",async()=>{
   const f=await seedParticipation(db,{single:true,prepare:false}),root=f.entries[0]!;
   const c=await db.migrator.connect();let version=0;
   try{
    const original=(await c.query("SELECT declaration FROM public.portal_registration_revision WHERE event_id=$1 AND request_id=$2 AND revision=1",[f.event,root.id])).rows[0]!.declaration;
    await c.query("BEGIN");
    for(let n=2;n<=32;n++)await c.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,config_version_seen,notice_version) VALUES($1,$2,$3,'INITIAL',$4::jsonb,2,2)",[f.event,root.id,n,JSON.stringify(original)]);
    const changed=await c.query("UPDATE public.portal_registration SET latest_revision=32,pending_revision=32,version=version+31 WHERE event_id=$1 AND id=$2 RETURNING version",[f.event,root.id]);version=Number(changed.rows[0]!.version);await c.query("COMMIT");
    await c.query("BEGIN");try{
     await assert.rejects(c.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,base_participation_version,config_version_seen,notice_version) VALUES($1,$2,33,'CORRECTION',$3::jsonb,1,2,2)",[f.event,root.id,JSON.stringify(original)]),{code:"23514"});
    }finally{await c.query("ROLLBACK");}
   }finally{c.release();}
   root.version=version;root.revision=32;await f.prepare();
   const preview=await f.service.participation.preview(f.user,f.event,{});assert.equal(preview.acceptable,true);
   await f.service.participation.cutover(f.user,f.event,{operationKey:randomUUID(),token:preview.token,rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true});
   const owned=await db.migrator.connect();try{
    await owned.query("BEGIN");
    await owned.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,base_participation_version,config_version_seen,notice_version) VALUES($1,$2,33,'WITHDRAWAL',NULL,1,3,3)",[f.event,root.id]);
    await owned.query("UPDATE public.portal_registration SET latest_revision=33,pending_revision=33,workflow='PENDING',version=version+1 WHERE event_id=$1 AND id=$2",[f.event,root.id]);
    await owned.query("UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=$1",[f.event]);await owned.query("COMMIT");
    const row=(await owned.query("SELECT count(*) FILTER(WHERE kind<>'WITHDRAWAL')::int ordinary,count(*) FILTER(WHERE kind='WITHDRAWAL')::int withdrawals FROM public.portal_registration_revision WHERE event_id=$1 AND request_id=$2",[f.event,root.id])).rows[0]!;
    assert.equal(row.ordinary,32);assert.equal(row.withdrawals,1);
    const active=(await owned.query("SELECT count(*)::int n FROM public.portal_person WHERE event_id=$1 AND status='ACTIVE'",[f.event])).rows[0]!;assert.equal(active.n,8);
   }catch(e){await owned.query("ROLLBACK");throw e;}finally{owned.release();}
  });
  await t.test("explicitly linked secondary fixture counts once and has no primary private access",async()=>{
   const f=await seedParticipation(db,{single:true}),preview=await f.service.participation.preview(f.user,f.event,{});
   await f.service.participation.cutover(f.user,f.event,{operationKey:randomUUID(),token:preview.token,rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true});
   const secondary=await f.service.start(f.event,{expectedConfigVersion:3},"198.51.100.230"),c=await db.migrator.connect();let person="",primary="",name="";
   try{
    const row=(await c.query("SELECT p.id,p.primary_request_id,v.declaration->>'displayName' name FROM public.portal_person p JOIN public.portal_registration_revision v ON v.event_id=p.event_id AND v.request_id=p.accepted_request_id AND v.revision=p.accepted_revision WHERE p.event_id=$1 ORDER BY p.id LIMIT 1",[f.event])).rows[0]!;
    person=String(row.id);primary=String(row.primary_request_id);name=String(row.name);
    const declaration={displayName:"Private secondary "+randomUUID(),clubId:f.program.groups[0]!.clubId,blockId:f.block,adultAttestation:true,noticeVersion:3,preferredGroupId:f.program.groups[0]!.id,contactEmail:null,experienceText:null,personalEquipment:[]};
    await c.query("BEGIN");
    await c.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,config_version_seen,notice_version) VALUES($1,$2,1,'INITIAL',$3::jsonb,3,3)",[f.event,secondary.body.requestId,JSON.stringify(declaration)]);
    await c.query("UPDATE public.portal_registration SET latest_revision=1,pending_revision=NULL,workflow='CLOSED',last_decision='DUPLICATE',canonical_person_id=$3,version=version+1 WHERE event_id=$1 AND id=$2",[f.event,secondary.body.requestId,person]);await c.query("COMMIT");
    const count=(await c.query("SELECT count(*)::int people,(SELECT count(DISTINCT (p.id,s->>'id')) FROM public.portal_person p JOIN public.seminar_program program ON program.event_id=p.event_id CROSS JOIN LATERAL jsonb_array_elements(program.document->'sessions') s WHERE p.event_id=$1 AND p.status='ACTIVE' AND s->'groupIds' ? p.group_id::text)::int edges FROM public.portal_person WHERE event_id=$1 AND status='ACTIVE'",[f.event])).rows[0]!;
    assert.equal(count.people,8);assert.equal(count.edges,24);
   }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
   const response=await f.service.self(f.event,secondary.sessionSecret),serialized=JSON.stringify(response);
   assert.equal(response.requestId,secondary.body.requestId);assert.equal(serialized.includes(person),false);assert.equal(serialized.includes(primary),false);assert.equal(serialized.includes(name),false);
  });
  await t.test("idempotent strict current readiness after negative transactions",async()=>{assert.equal((await verifyProductionSchema(db.runtime,directory)).applied,23);});
  await t.test("actual wrong migration-history checksum refuses startup, exact restore recovers",async()=>{
   const c=await db.migrator.connect();let original="";
   try{
    original=String((await c.query("SELECT checksum FROM public.schema_migrations WHERE version='0023'")).rows[0]!.checksum);
    await c.query("UPDATE public.schema_migrations SET checksum=$1 WHERE version='0023'",["0".repeat(64)]);
    await assert.rejects(verifyProductionSchema(db.runtime,directory));
   }finally{if(original)await c.query("UPDATE public.schema_migrations SET checksum=$1 WHERE version='0023'",[original]);c.release();}
   assert.equal((await verifyProductionSchema(db.runtime,directory)).applied,23);
  });
 }finally{await db.close();}
});
