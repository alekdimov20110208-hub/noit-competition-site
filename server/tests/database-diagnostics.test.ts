import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.ts";
import { DatabaseDiagnosticError, databaseDiagnostic } from "../src/db/diagnostics.ts";
import { verifyProductionDatabaseIdentity } from "../src/db/identity.ts";
import type { PoolClient } from "pg";

test("identity mismatch, unsafe role and transient verification retain separate sanitized categories", async () => {
  const expected = {databaseId:"00000000-0000-4000-8000-000000000001",projectRef:"synthetic-local"};
  const base = {database_id:expected.databaseId,project_ref:expected.projectRef,environment:"production",runtime_role:"budograph_runtime",safe_role:true};
  for (const [row,code] of [[{...base,project_ref:"other"},"IDENTITY_MISMATCH"],[{...base,safe_role:false},"RUNTIME_ROLE_MISMATCH"]] as const) {
    const client = {query:async()=>({rows:[row]})} as unknown as PoolClient;
    await assert.rejects(verifyProductionDatabaseIdentity(client,expected), error=>databaseDiagnostic(error)===code);
  }
  for(const [code,expectedCode] of [["55P03","LOCK_TIMEOUT"],["ECONNRESET","CONNECTION_LOST"],["42601","VERIFICATION_QUERY_FAILED"]] as const) {
    const client={query:async()=>{throw Object.assign(new Error("SYNTHETIC_SECRET"),{code});}} as unknown as PoolClient;
    await assert.rejects(verifyProductionDatabaseIdentity(client,expected),error=>{
      assert.equal(String(error).includes("SYNTHETIC_SECRET"),false);return databaseDiagnostic(error)===expectedCode;
    });
  }
});

test("lock contention returns retryable 503 with no raw diagnostic; identity mismatch fails closed", async t => {
  const logs:string[]=[];
  const app=createApp({checkDatabase:async()=>{},logger:{stream:{write:line=>logs.push(line)}}});
  app.get("/test-lock",async()=>{throw Object.assign(new Error("SYNTHETIC_SECRET"),{code:"55P03"});});
  app.get("/test-identity",async()=>{throw new DatabaseDiagnosticError("IDENTITY_MISMATCH");});
  t.after(()=>app.close());
  const lock=await app.inject("/test-lock"),identity=await app.inject("/test-identity");
  assert.equal(lock.statusCode,503);assert.equal(lock.headers["retry-after"],"1");
  assert.deepEqual(lock.json(),{status:"error",code:"DATABASE_TEMPORARILY_UNAVAILABLE"});
  assert.equal(identity.statusCode,500);assert.equal(identity.headers["retry-after"],undefined);
  assert.ok(logs.some(x=>x.includes("LOCK_TIMEOUT")));assert.ok(logs.some(x=>x.includes("IDENTITY_MISMATCH")));
  assert.equal(logs.join("").includes("SYNTHETIC_SECRET"),false);
});
