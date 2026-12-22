import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createDiagnostics, recordFailure, safeErrorCode, safeSqlstate } from "../src/staging/diagnostics.ts";

type Callable = (...args: unknown[]) => unknown;
const repo = resolve(".");
const evidence = process.env.NOIT02B_EVIDENCE_ROOT ? resolve(process.env.NOIT02B_EVIDENCE_ROOT) : undefined;
const inputRoot = resolve(process.env.NOIT02B_INPUT_ROOT ?? repo);
assert.ok(inputRoot === repo || (evidence !== undefined && inputRoot.startsWith(evidence + sep)));
const sources = {
  cli: "server/scripts/staging-database.ts",
  login: "server/scripts/staging-runtime-login.ts",
  activation: "server/src/staging/activation.ts",
  catalog: "server/src/staging/catalog.ts",
  account: "server/src/staging/first-account.ts",
  errors: "server/tests/staging-connection-errors.test.ts",
  probe: "server/tests/staging-connection-probe.test.ts",
  witness: "server/tests/staging-witness-package.test.ts",
};
let matrixCases = 0, controlChecks = 0;
const text = (relative: string) => readFileSync(resolve(inputRoot, relative), "utf8");
const parse = (relative: string) => ts.createSourceFile(relative, text(relative), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function compile(code: string, bindings: Record<string, unknown>): Record<string, Callable> {
  assert.doesNotMatch(code, /\b(?:process|require|import)\b/, "no entrypoint, imports or ambient process in extracted fragment");
  const compiled = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
    reportDiagnostics: true,
  });
  assert.equal(compiled.diagnostics?.length ?? 0, 0, "fragment syntax");
  return runInNewContext(compiled.outputText, bindings, { timeout: 1000 }) as Record<string, Callable>;
}
function functions(relative: string, names: string[], bindings: Record<string, unknown> = {}) {
  const file = parse(relative);
  const declarations = names.map((name) => {
    const found = file.statements.filter((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === name);
    const arrows = file.statements.filter(ts.isVariableStatement).flatMap((n) => Array.from(n.declarationList.declarations)).filter((n) => ts.isIdentifier(n.name) && n.name.text === name && n.initializer && ts.isArrowFunction(n.initializer));
    assert.equal(found.length + arrows.length, 1, "unique function/factory " + name);
    return found.length ? found[0]!.getText(file).replace(/^export\s+/, "") : "const " + arrows[0]!.getText(file) + ";";
  });
  return compile(declarations.join("\n") + "\n;({" + names.join(",") + "});", bindings);
}
async function outcome(work: () => unknown) {
  matrixCases++;
  try { return { threw: false, value: await work(), error: undefined as unknown }; }
  catch (error) { return { threw: true, value: undefined, error }; }
}
function check(out: Awaited<ReturnType<typeof outcome>>, primary: boolean, cleanup: boolean, p: unknown, c: unknown) {
  assert.equal(out.threw, primary || cleanup);
  if (out.threw) assert.equal(out.error, primary ? p : c, "exact exception identity/primitive");
}
const primaryValues: unknown[] = [Object.assign(Error("synthetic primary"), { code: "42501" }), undefined, null, false, 0, ""];
function variants() {
  return [false, true].flatMap((primary) =>
    [false, true].flatMap((cleanup) => (primary ? primaryValues : [undefined]).map((p) => ({
      primary, cleanup, p, c: Object.assign(Error("synthetic cleanup"), { code: "08006" }),
    }))));
}
const stateBindings = { recordFailure, safeSqlstate, safeErrorCode };
const identity = { projectRef: "synthetic-project", databaseId: "synthetic-database" };

test("lint contract: CLI release preserves primary and cleanup obligations", { concurrency: false }, async () => {
  const file = parse(sources.cli);
  const matches: ts.TryStatement[] = [];
  function visit(n: ts.Node) {
    if (ts.isTryStatement(n) && n.finallyBlock?.getText(file).includes("db.release(true)") && n.tryBlock.getText(file).includes('diagnostics.phase = "client_tls"')) matches.push(n);
    ts.forEachChild(n, visit);
  }
  visit(file); assert.equal(matches.length, 1);
  const selected = matches[0]!, parent = selected.parent;
  assert.ok(ts.isBlock(parent));
  const index = parent.statements.indexOf(selected);
  const prefix = parent.statements.slice(0, index).filter((n) => ts.isVariableStatement(n) && n.getText(file).includes("operationFailed"));
  assert.equal(prefix.length, 1);
  const start = parent.statements.indexOf(prefix[0]!);
  const fragment = parent.statements.slice(start).map((n) => n.getText(file)).join("\n");
  assert.match(fragment, /if \(releaseFailed\) throw releaseError;/);
  for (const mode of ["inspect", "apply", "verify"]) for (const v of variants()) {
    const trace: string[] = [], diagnostics = createDiagnostics(false), success = { mode, accepted: true };
    const operation = async () => { trace.push("operation"); if (v.primary) throw v.p; if (mode === "inspect") diagnostics.rollbackStatus = "confirmed"; return success; };
    const loaded = compile("async function boundary(){let report;\n" + fragment + "\nreturn report;}\n;({boundary});", {
      ...stateBindings, diagnostics, mode, env: {}, target: {},
      db: { release(destroy: boolean) { assert.equal(destroy, true); trace.push("release"); if (v.cleanup) throw v.c; } },
      verifyStagingClientTls() { trace.push("tls"); },
      inspectStaging: operation, activateStaging: operation, verifyStaging: operation,
    });
    const out = await outcome(() => loaded.boundary!());
    check(out, v.primary, v.cleanup, v.p, v.c);
    assert.deepEqual(trace, ["tls", "operation", "release"]);
    if (!out.threw) assert.equal(out.value, success);
    if (v.cleanup) assert.equal(diagnostics.connectionCloseStatus, "failed");
    if (v.primary) assert.equal(diagnostics.failurePhase, "operation");
    else if (v.cleanup) assert.equal(diagnostics.failurePhase, "connection_close");
  }
});

test("lint contract: inspect rollback result, errors and secondary diagnostics", { concurrency: false }, async () => {
  for (const withDiagnostics of [false, true]) for (const v of variants()) {
    const trace: string[] = [], d = createDiagnostics(true), witness = { verified: true }, catalog = { empty: true };
    const loaded = functions(sources.activation, ["inspectStaging"], {
      ...stateBindings, STAGING: identity, pinnedMigrations: async () => [],
      stagingFile: async () => "", digest: () => "f".repeat(64),
      serverWitness: async () => { trace.push("witness"); if (v.primary) throw v.p; return witness; },
      initialSnapshot: async () => catalog,
    });
    const db = { async query(sql: string) {
      trace.push(sql);
      if (sql === "ROLLBACK" && v.cleanup) throw v.c;
      return { command: sql === "ROLLBACK" ? "ROLLBACK" : "BEGIN", rows: [] };
    } };
    const out = await outcome(() => loaded.inspectStaging!(db, withDiagnostics ? d : undefined));
    check(out, v.primary, v.cleanup, v.p, v.c);
    assert.deepEqual(trace, ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "witness", "ROLLBACK"]);
    if (!out.threw) {
      const result = out.value as Record<string, unknown>;
      assert.equal(result.witness, witness); assert.equal(result.catalog, catalog);
      assert.equal(result.fingerprint, "f".repeat(64));
    }
    if (withDiagnostics) {
      assert.equal(d.rollbackStatus, v.cleanup ? "failed" : "confirmed");
      if (v.primary) assert.equal(d.failurePhase, "server_witness");
      else if (v.cleanup) assert.equal(d.failurePhase, "rollback");
    }
  }
});

test("lint contract: activation reset/unlock flow and exact failure precedence", { concurrency: false }, async () => {
  class FixedDate extends Date { static now() { return 1700000000000; } }
  for (const kind of ["reset", "unlock"]) for (const v of variants()) {
    const d = createDiagnostics(false), trace: string[] = [], fingerprint = "f".repeat(64);
    let resets = 0, inspections = 0;
    const loaded = functions(sources.activation, ["activateStaging"], {
      ...stateBindings, STAGING: identity, Date: FixedDate,
      inspectStaging: async () => { inspections++; return { fingerprint }; },
      stagingFile: async (name: string) => name === "catalog-reference.json" ? '{"staging":{}}' : "SYNTHETIC_SQL",
      digest: () => "same", pinnedMigrations: async () => [],
      runMigrationFiles: async () => { if (v.primary) throw v.p; return { applied: 16, alreadyApplied: 0 }; },
      verifyStaging: async () => ({ verified: true }), applicationCatalog: async () => ({}),
      activationRollback: async () => { assert.fail("unexpected rollback"); },
    });
    const db = {
      on() {}, removeListener() {},
      async query(sql: string) {
        trace.push(sql);
        if (sql === "RESET ROLE") {
          resets++;
          if (v.cleanup && kind === "reset" && resets === (v.primary ? 1 : 2)) throw v.c;
        }
        if (sql.startsWith("SELECT pg_advisory_unlock") && v.cleanup && kind === "unlock") throw v.c;
        if (sql.startsWith("SELECT has_database_privilege")) return { rows: [{ unsafe: false }] };
        if (sql.startsWith("SELECT format(")) return { rows: [{ sql: "SYNTHETIC_SET_PASSWORD" }] };
        return { rows: [] };
      },
    };
    const out = await outcome(() => loaded.activateStaging!(db, fingerprint, "c".repeat(64), new Date(FixedDate.now() + 86400000).toISOString(), d));
    check(out, v.primary, v.cleanup, v.p, v.c);
    assert.equal(inspections, 2);
    assert.equal(resets, v.primary ? 1 : 2);
    const unlock = "SELECT pg_advisory_unlock(1112884303,1196573008)";
    if (v.cleanup && kind === "reset") {
      assert.equal(trace.includes(unlock), false, "failed reset still skips unlock");
      assert.equal(d.activationCleanup.resetRole.status, "failed");
      assert.equal(d.activationCleanup.advisoryUnlock.status, "not_attempted");
    } else {
      assert.deepEqual(trace.slice(-2), ["RESET ROLE", unlock]);
      assert.equal(d.activationCleanup.resetRole.status, "confirmed");
      assert.equal(d.activationCleanup.advisoryUnlock.status, v.cleanup ? "failed" : "confirmed");
    }
    if (!out.threw) {
      const result = out.value as Record<string, unknown>;
      assert.equal(result.status, "STAGING_DATABASE_ACTIVATED");
      assert.equal(result.initialFingerprint, fingerprint);
      assert.equal(result.usersCreated, 0); assert.equal(result.supabaseMetadataWrites, 0);
    }
    if (v.primary) assert.equal(d.failurePhase, "migrations");
    else if (v.cleanup) assert.equal(d.failurePhase, "activation_cleanup");
  }
});

test("lint contract: catalog restoration, exact operations and falsy exceptions", { concurrency: false }, async () => {
  const expected = ["search_path_read", "search_path_set", "application_tables", "application_columns", "application_constraints", "application_indexes", "application_policies", "application_functions", "application_triggers", "application_defaults", "search_path_restore"];
  for (const withDiagnostics of [false, true]) for (const v of variants()) {
    const d = createDiagnostics(true), trace: string[] = [];
    d.phase = "catalog";
    const loaded = functions(sources.catalog, ["catalogReader", "applicationCatalog"], stateBindings);
    let number = 0;
    const db = { async query(sql: string, values?: unknown[]) {
      number++;
      const operation = d.catalogOperation ?? (number === 1 ? "search_path_read" : number === 2 ? "search_path_set" : sql.includes("$1,false)") ? "search_path_restore" : "application_tables");
      trace.push(withDiagnostics ? operation : sql);
      if (sql.startsWith("SELECT current_setting")) return { rows: [{ path: "fixture_path" }] };
      if (sql.includes("set_config('search_path',$1")) {
        assert.deepEqual(Array.from(values ?? []), ["fixture_path"]);
        if (v.cleanup) throw v.c;
      }
      if (sql.startsWith("SELECT n.nspname,c.relname,c.relkind") && v.primary) throw v.p;
      return { rows: [] };
    } };
    const out = await outcome(() => loaded.applicationCatalog!(db, withDiagnostics ? d : undefined));
    check(out, v.primary, v.cleanup, v.p, v.c);
    assert.equal(number, v.primary ? 4 : 11);
    if (withDiagnostics) {
      assert.deepEqual(trace, v.primary ? [...expected.slice(0, 3), "search_path_restore"] : expected);
      assert.equal(d.searchPathRestorationStatus, v.cleanup ? "failed" : "confirmed");
      if (v.primary) assert.equal(d.failureOperation, "application_tables");
      else if (v.cleanup) assert.equal(d.failureOperation, "search_path_restore");
    }
    if (!out.threw) assert.deepEqual(JSON.parse(JSON.stringify(out.value)), Object.fromEntries(expected.slice(2, 10).map((x) => [x.replace("application_", ""), []])));
  }
});

test("lint contract: runtime rollback mismatch/rejection retains state and first failure", { concurrency: false }, async () => {
  class FakeTls {
    encrypted = true; authorized = true; authorizationError = null;
    getProtocol() { return "TLSv1.3"; }
    getPeerCertificate() { return {}; }
  }
  const host = "aws-1-eu-central-1.pooler.supabase.com", checkServerIdentity = () => undefined;
  for (const primary of [false, true]) for (const cleanup of ["ok", "mismatch", "reject"]) {
    const loaded = functions(sources.login, ["runtimeLoginState", "fail", "checkRuntimeIdentity"], {
      STAGING: identity, expected: {}, host, TLSSocket: FakeTls, checkServerIdentity, safeSqlstate,
      verifyProductionDatabaseIdentity: async () => { if (primary) throw Object.assign(Error("synthetic identity"), { code: "42501" }); },
    });
    const state = loaded.runtimeLoginState!() as Record<string, unknown>, calls: string[] = [];
    const db = {
      host, port: 5432, database: "postgres", user: "budograph_runtime." + identity.projectRef,
      ssl: { rejectUnauthorized: true, checkServerIdentity, ca: ["synthetic memory-only CA"] },
      connection: { stream: new FakeTls() },
      async query(sql: string) {
        calls.push(sql);
        if (sql === "ROLLBACK" && cleanup === "reject") throw Object.assign(Error("synthetic rollback"), { code: "08006" });
        return { command: sql === "ROLLBACK" ? cleanup === "mismatch" ? "WRONG" : "ROLLBACK" : "BEGIN", rows: [] };
      },
    };
    const out = await outcome(() => loaded.checkRuntimeIdentity!(db, state));
    assert.equal(out.threw, false);
    assert.deepEqual(calls, ["BEGIN READ ONLY", "ROLLBACK"]);
    assert.equal(state.rollbackStatus, cleanup === "ok" ? "confirmed" : "failed");
    assert.equal(state.failurePhase, primary ? "runtime_identity" : cleanup === "ok" ? null : "rollback");
    assert.equal(state.errorCode, primary ? "RUNTIME_IDENTITY_FAILED" : cleanup === "ok" ? "NONE" : "ROLLBACK_FAILED");
    assert.equal(state.sqlstate, primary ? "42501" : cleanup === "reject" ? "08006" : null);
  }
});

test("lint contract: all UTF-16 control boundaries and field normalization", { concurrency: false }, () => {
  const loaded = functions(sources.account, ["hasAccountControlCharacter", "validateFirstAccountFields"]);
  const validate = loaded.validateFirstAccountFields!;
  const valid = { email: " person@example.invalid ", name: "Person", password: "Abcdefghijklm" };
  for (let code = 0; code <= 65535; code++) {
    const rejected = code <= 31 || code === 127, character = String.fromCharCode(code);
    for (const field of ["name", "password"]) {
      const input = { ...valid, [field]: "prefix" + character + "suffixtail" };
      let threw = false;
      try { validate(input); } catch { threw = true; }
      assert.equal(threw, rejected, "control classification code unit " + code + " field " + field);
      controlChecks++;
    }
  }
  const result = validate({ email: "  PERSON@EXAMPLE.INVALID ", name: "  Живко 😀  ", password: "  preserved password  " }) as Record<string, unknown>;
  assert.equal(result.email, "person@example.invalid"); assert.equal(result.name, "Живко 😀"); assert.equal(result.password, "  preserved password  ");
  for (const length of [11, 12, 128, 129]) {
    const work = () => validate({ ...valid, password: "x".repeat(length) });
    if (length === 12 || length === 128) assert.doesNotThrow(work);
    else assert.throws(work);
  }
  for (const input of [null, {}, { ...valid, name: " " }, { ...valid, name: 7 }, { ...valid, password: 7 }, { ...valid, email: "invalid" }, { ...valid, name: "x".repeat(101) }]) assert.throws(() => validate(input));
});

function regex(relative: string, pin: boolean): RegExp {
  const file = parse(relative), found: string[] = [];
  function visit(n: ts.Node) {
    if (ts.isRegularExpressionLiteral(n)) {
      const literal = n.getText(file);
      if (pin ? literal.startsWith("/^ ") && literal.includes("[a-f0-9]{64}") : literal.includes("pool\\.connect")) found.push(literal);
    }
    ts.forEachChild(n, visit);
  }
  visit(file); assert.equal(found.length, 1, "unique regex");
  return runInNewContext(found[0]!) as RegExp;
}
test("lint contract: source extraction and exact pin grammars remain equivalent", { concurrency: false }, () => {
  const after = regex(sources.errors, false);
  const sample = "  try {\n    db = await pool.connect();\n  } catch (error) {\n    throw error;\n  }\n  diagnostics.connectionEstablished = true;";
  for (const [value, expected] of [[sample, true], [" " + sample, true], [sample.replace("    db", "   db"), false], [sample.replace("diagnostics.connectionEstablished", "wrong"), false]] as const) {
    assert.equal(after.test(value), expected);
  }
  assert.ok(after.test(sample));
  for (const relative of [sources.probe, sources.witness]) {
    const pattern = regex(relative, true);
    for (const spaces of ["   ", "    ", "     ", "\t"]) for (const hash of ["a".repeat(64), "A".repeat(64), "a".repeat(63), "g".repeat(64)]) {
      const value = spaces + "'a.ts' = '" + hash + "'";
      const expected = spaces === "    " && hash === "a".repeat(64);
      assert.equal(new RegExp(pattern.source, pattern.flags).test(value), expected);
    }
    const count = relative === sources.probe ? 11 : 18;
    const input = Array.from({ length: count }, (_, i) => "    'p" + i + ".ts' = '" + "a".repeat(64) + "'").join("\n");
    assert.equal([...input.matchAll(pattern)].length, count);
    assert.equal([...input.split("\n").slice(1).join("\n").matchAll(new RegExp(pattern.source, pattern.flags))].length, count - 1);
    const duplicate = "    'same.ts' = '" + "a".repeat(64) + "'";
    assert.equal([...(duplicate + "\n" + duplicate).matchAll(new RegExp(pattern.source, pattern.flags))].length, 2, "lexical parser does not silently deduplicate");
  }
});

test("lint contract: cooked predicate and all catalog SQL are immutable", { concurrency: false }, () => {
  const expectedPredicate = "if($text -match 'Diagnostics.Process|Read-Host|Start-Process|Invoke-Expression|FileStream|pnpm'){throw 'Unsafe validator dependency'}";
  const line = text(sources.witness).split(/\r?\n/).find((x) => x.startsWith("if($text -match '"));
  assert.ok(line); const tick = String.fromCharCode(96);
  assert.equal(line.includes(tick) || line.includes("$" + "{"), false);
  const cooked = runInNewContext(tick + line + tick) as string;
  assert.equal(cooked, expectedPredicate);
  const pattern = cooked.match(/-match '([^']+)'/)![1]!;
  for (const unsafe of ["Diagnostics.Process", "DiagnosticsXProcess", "Read-Host", "Start-Process", "Invoke-Expression", "FileStream", "pnpm"]) assert.equal(new RegExp(pattern, "i").test(unsafe), true);
  assert.equal(new RegExp(pattern, "i").test("harmless"), false);
  const file = parse(sources.catalog), sql: string[] = [];
  function visit(n: ts.Node) {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && /^SELECT\b/.test(n.text)) sql.push(n.text.replace(/\r\n/g, "\n"));
    ts.forEachChild(n, visit);
  }
  visit(file); assert.equal(sql.length, 26);
  assert.equal(createHash("sha256").update(JSON.stringify(sql)).digest("hex"), "c333da8125f75d256ef0f8bcc6839ec96ca0cbde555c1ee0381c72e234a8ec0b");
});
test.after(() => console.log(JSON.stringify({ matrixCases, controlChecks, capabilities: "AST fragments and memory stubs only; no entrypoints/DB/TLS/children" })));
