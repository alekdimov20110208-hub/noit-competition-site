// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { cp,mkdtemp,readFile,writeFile,unlink,rename,mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve,join } from "node:path";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { readProductionContract,type ProductionContract } from "../src/db/production-contract.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
const current = resolve("server/migrations");
const pinAnchor = "295d9b9bdc0ce171826a37a9c94b35b1ca370babf224c70920deef8117cc932a";
const digest = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
const json = async (p: string, value: unknown) => writeFile(p,JSON.stringify(value,null,2)+"\n");
async function copy(version: 2 | 3 | 4 = 4) {
  const dir = await mkdtemp(join(tmpdir(),"b2b-contract-"));
  await cp(current,dir,{recursive:true});
  const m = JSON.parse(await readFile(join(dir,"production-manifest.json"),"utf8")) as ProductionContract;
  // Project v4 from the immutable v10 prefix in a private fixture only.
  // Never feed later migration files to a historical-contract test.
  assert.equal(m.contractVersion,11);
  assert.equal(m.pins.length,28);
  for (const later of m.pins.slice(21)) {
    await unlink(join(dir,later.name));
    const cats=later.version==="0028"?m.catalogs:m.migrationCatalogs[later.version]!;
    for(const env of ["production","staging"] as const) await unlink(join(dir,cats[env].file));
    delete m.migrationCatalogs[later.version];
  }
  m.contractVersion=4; m.states=["0021"]; m.pins=m.pins.slice(0,21);
  m.catalogs=m.migrationCatalogs["0021"]!;delete m.migrationCatalogs["0021"];
  await json(join(dir,"production-manifest.json"),m);
  if (version < 4) {
    await unlink(join(dir,m.pins[20]!.name));
    for (const env of ["production","staging"] as const) await unlink(join(dir,m.catalogs[env].file));
    m.contractVersion=3;m.states=["0020"];m.pins=m.pins.slice(0,20);
    m.catalogs=m.migrationCatalogs["0020"]!;delete m.migrationCatalogs["0020"];
    await json(join(dir,"production-manifest.json"),m);
  }
  if (version === 2) {
    await unlink(join(dir,m.pins[19]!.name));
    for (const env of ["production","staging"] as const) await unlink(join(dir,m.catalogs[env].file));
    m.contractVersion=2; m.states=["0019"]; m.pins=m.pins.slice(0,19);
    m.catalogs=m.migrationCatalogs["0019"]!;
    delete m.migrationCatalogs["0019"];
    await json(join(dir,"production-manifest.json"),m);
  }
  return {dir,m};
}
async function refusedBeforeConnection(dir: string, pattern: RegExp) {
  let connections=0;
  const pool = {connect: async () => {connections++;throw new Error("UNEXPECTED_CONNECTION");}} as unknown as Pick<Pool,"connect">;
  await assert.rejects(verifyProductionSchema(pool,dir),pattern);
  assert.equal(connections,0);
}
test("historical v3 requires exact20, immutable19 anchor, ten catalog references and explicit16..20 prefixes", async () => {
  const {dir}=await copy(3),c = await readProductionContract(dir);
  assert.equal(c.manifest.contractVersion,3);
  assert.equal(c.files.length,20);
  assert.equal(c.files[19]!.name,"0020_participant_portal_intake.sql");
  assert.equal(digest(JSON.stringify(c.manifest.pins.slice(0,19).map(p=>[p.version,p.name,p.checksum]))),pinAnchor);
  assert.deepEqual(c.profile.upgradePrefixes,[16,17,18,19,20]);
  assert.deepEqual(Object.keys(c.migrationCatalogs),["0016","0017","0018","0019"]);
  assert.deepEqual(c.manifest.migrationCatalogs["0019"]!.production.file,"catalog-production.json");
  assert.deepEqual(c.manifest.catalogs.production.file,"catalog-0020-production.json");
  assert.equal(Object.keys(c.catalogs.production).length,10);
});
test("historical v4 requires exact21, frozen20 and twelve catalog references", async () => {
  const c=await readProductionContract((await copy(4)).dir);
  assert.equal(c.manifest.contractVersion,4);assert.equal(c.files.length,21);
  assert.equal(c.files[20]!.name,"0021_participant_portal_access.sql");
  assert.deepEqual(c.profile.upgradePrefixes,[16,17,18,19,20,21]);
  assert.deepEqual(Object.keys(c.migrationCatalogs),["0016","0017","0018","0019","0020"]);
  assert.equal(c.manifest.migrationCatalogs["0020"]!.production.file,"catalog-0020-production.json");
  assert.equal(c.manifest.catalogs.production.file,"catalog-0021-production.json");
});
test("historical v2 distribution remains exact19 with eight verified references and16..19 prefixes", async () => {
  const {dir}=await copy(2),c=await readProductionContract(dir);
  assert.equal(c.files.length,19);assert.equal(c.profile.targetVersion,"0019");
  assert.deepEqual(c.profile.upgradePrefixes,[16,17,18,19]);
  assert.deepEqual(Object.keys(c.migrationCatalogs),["0016","0017","0018"]);
  assert.equal(c.manifest.catalogs.production.file,"catalog-production.json");
});
test("unknown contract, wrong target state, omitted prefix and duplicate pin fail before connection", async () => {
  const a=await copy();await json(join(a.dir,"production-manifest.json"),{...a.m,contractVersion:12});
  await refusedBeforeConnection(a.dir,/supported migration contract version/);
  const b=await copy();b.m.states=["0019"];await json(join(b.dir,"production-manifest.json"),b.m);
  await refusedBeforeConnection(b.dir,/exact canonical versioned/);
  const c=await copy();delete c.m.migrationCatalogs["0017"];await json(join(c.dir,"production-manifest.json"),c.m);
  await refusedBeforeConnection(c.dir,/Exact historical catalog prefixes/);
  const d=await copy();d.m.pins[1]!.version="0001";await json(join(d.dir,"production-manifest.json"),d.m);
  await refusedBeforeConnection(d.dir,/exact canonical versioned/);
});
test("missing/extra/renamed SQL and non-flat directories fail before connection", async () => {
  const a=await copy();await unlink(join(a.dir,a.m.pins[19]!.name));
  await refusedBeforeConnection(a.dir,/exact canonical versioned/);
  const b=await copy();await writeFile(join(b.dir,"0022_unapproved.sql"),"SELECT 1;\n");
  await refusedBeforeConnection(b.dir,/exact canonical versioned/);
  const c=await copy();await rename(join(c.dir,c.m.pins[19]!.name),join(c.dir,"0020_unapproved.sql"));
  c.m.pins[19]!.name="0020_unapproved.sql";await json(join(c.dir,"production-manifest.json"),c.m);
  await refusedBeforeConnection(c.dir,/Historical 0001-0019 pin identity changed/);
  const d=await copy();await mkdir(join(d.dir,"unapproved"));
  await refusedBeforeConnection(d.dir,/flat regular files/);
});
test("historical SQL byte change is rejected even when the attacker also updates its manifest pin", async () => {
  for (const repin of [false,true]) {
    const {dir,m}=await copy(),file=join(dir,m.pins[0]!.name);
    const changed=Buffer.concat([await readFile(file),Buffer.from("\n")]);await writeFile(file,changed);
    if(repin){m.pins[0]!.checksum=digest(changed);await json(join(dir,"production-manifest.json"),m);}
    await refusedBeforeConnection(dir,repin?/Historical 0001-0019 pin identity changed/:/checksum mismatch/);
  }
});
test("historical catalog raw bytes/line endings cannot be repaired by repinning", async () => {
  for(const repin of [false,true]){
    const {dir,m}=await copy(),pin=m.migrationCatalogs["0019"]!.production,file=join(dir,pin.file);
    const changed=Buffer.concat([await readFile(file),Buffer.from("\r\n")]);await writeFile(file,changed);
    if(repin){pin.sha256=digest(changed);await json(join(dir,"production-manifest.json"),m);}
    await refusedBeforeConnection(dir,repin?/Historical catalog pin identity changed/:/catalog reference checksum mismatch/);
  }
});
test("new catalog still needs exact name/checksum and all ten sections; no fallback to v2", async () => {
  const a=await copy(),pin=a.m.catalogs.production;
  await writeFile(join(a.dir,pin.file),Buffer.concat([await readFile(join(a.dir,pin.file)),Buffer.from("\n")]));
  await refusedBeforeConnection(a.dir,/catalog reference checksum mismatch/);
  const b=await copy();const data=JSON.parse(await readFile(join(b.dir,b.m.catalogs.production.file),"utf8")) as Record<string,unknown>;
  delete data.constraints;await json(join(b.dir,b.m.catalogs.production.file),data);
  b.m.catalogs.production.sha256=digest(await readFile(join(b.dir,b.m.catalogs.production.file)));
  await json(join(b.dir,"production-manifest.json"),b.m);
  await refusedBeforeConnection(b.dir,/catalog reference structure is invalid/);
  const c=await copy();c.m.catalogs.production.file="../outside.json";
  await json(join(c.dir,"production-manifest.json"),c.m);
  await refusedBeforeConnection(c.dir,/catalog reference pin is invalid/);
});
function historyPool(rows: unknown[]) {
  const commands: string[]=[];let released=false;
  const client={
    query:async(input:string|{text:string})=>{
      const text=typeof input==="string"?input:input.text;commands.push(text);
      if(text.startsWith("SELECT current_user"))return{rows:[{role:"budograph_migrator",session:"postgres",database:"postgres"}]};
      if(text.includes("to_regclass"))return{rows:[{history:"schema_migrations"}]};
      if(text.startsWith("SELECT version"))return{rows};
      if(text.includes("pg_advisory_"))return{rows:[]};
      if(text==="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" || text==="ROLLBACK")return{rows:[]};
      throw new Error("UNEXPECTED_SQL_AFTER_BAD_HISTORY");
    },
    release:()=>{released=true;},
  };
  return{pool:{connect:async()=>client} as unknown as Pick<Pool,"connect">,commands,released:()=>released};
}
test("unsupported15 and gapped history are refused before catalog or pending SQL", async () => {
  const c=await readProductionContract(current);
  for(const rows of [c.manifest.pins.slice(0,15),c.manifest.pins.slice(0,19).filter(p=>p.version!=="0017")]){
    const f=historyPool(rows);
    await assert.rejects(runProductionMigrations(f.pool,current,"upgrade"),/canonical prefix|pending migration precedes/);
    assert.ok(f.released());assert.ok(!f.commands.includes("BEGIN"));
    assert.ok(!f.commands.some(x=>x.includes("CREATE TABLE")));
  }
});
test("v3 startup refuses19; a historical v2 directory refuses20", async () => {
  const historical=await copy(3),c=await readProductionContract(historical.dir);
  const nineteen=historyPool(c.manifest.pins.slice(0,19));
  await assert.rejects(verifyProductionSchema(nineteen.pool,historical.dir),/incomplete/);
  assert.ok(nineteen.released());
  const old=await copy(2),twenty=historyPool(c.manifest.pins);
  await assert.rejects(verifyProductionSchema(twenty.pool,old.dir),/Applied migration 0020 is missing/);
  assert.ok(twenty.released());
});
test("v4 refuses twenty-history and accepted0020 SQL/catalog tampering including repinning",async()=>{
  const projected=(await copy(4)).dir,c=await readProductionContract(projected),twenty=historyPool(c.manifest.pins.slice(0,20));
  await assert.rejects(verifyProductionSchema(twenty.pool,projected),/incomplete/);
  for(const repin of [false,true]){
    const a=await copy(),file=join(a.dir,a.m.pins[19]!.name),changed=Buffer.concat([await readFile(file),Buffer.from("\n")]);
    await writeFile(file,changed);
    if(repin){a.m.pins[19]!.checksum=digest(changed);await json(join(a.dir,"production-manifest.json"),a.m);}
    await refusedBeforeConnection(a.dir,repin?/Accepted 0001-0020 pin identity changed/:/checksum mismatch/);
    const b=await copy(),pin=b.m.migrationCatalogs["0020"]!.production,path=join(b.dir,pin.file);
    await writeFile(path,Buffer.concat([await readFile(path),Buffer.from("\r\n")]));
    if(repin){pin.sha256=digest(await readFile(path));await json(join(b.dir,"production-manifest.json"),b.m);}
    await refusedBeforeConnection(b.dir,repin?/Accepted ten historical catalog identities changed/:/catalog reference checksum mismatch/);
  }
  const extra=await copy();await writeFile(join(extra.dir,"unapproved.json"),"{}\n");
  await refusedBeforeConnection(extra.dir,/extra files refused/);
});

