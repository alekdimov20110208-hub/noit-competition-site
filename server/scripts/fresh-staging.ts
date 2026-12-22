// Private one-shot operator. Public target is frozen in the candidate. Secrets
// arrive only through the owner's anonymous stdin pipe, never a URL argument.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createDatabasePool } from "../src/db/pool.ts";
import { STAGING, stagingOwnerTarget } from "../src/staging/target.ts";
import { verifyStagingClientTls } from "../src/staging/client-tls.ts";
import { freshStaging, operation, type Action } from "../src/staging/fresh.ts";
import type { PoolClient } from "pg";

const report = operation();
const phase = process.argv[2];
const mode =
  phase === "apply" || phase === "inspect" || phase === "verify"
    ? phase
    : "invalid";
let pool: ReturnType<typeof createDatabasePool> | undefined;
let db: PoolClient | undefined;
let failed = false,
  ended = false,
  attempted = 0;
const deny = () => {
  throw new Error("REFUSED");
};
async function payload() {
  if (process.stdin.isTTY) deny();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const part of process.stdin) {
      size += part.length;
      if (size > 8192) deny();
      chunks.push(part);
    }
    const raw = Buffer.concat(chunks);
    try {
      return JSON.parse(raw.toString("utf8"));
    } finally {
      raw.fill(0);
    }
  } finally {
    for (const x of chunks) x.fill(0);
  }
}
try {
  if (
    process.argv.length !== 3 ||
    mode === "invalid" ||
    process.env.NODE_ENV !== "production" ||
    Object.keys(process.env).some((k) =>
      /^(?:PG|DATABASE_|STAGING_|RENDER|NODE_OPTIONS$|NODE_EXTRA_CA_CERTS$|NODE_TLS_REJECT_UNAUTHORIZED$|SSLKEYLOGFILE|SUPABASE_)/i.test(
        k,
      ),
    )
  )
    deny();
  const input = await payload();
  const keys =
    mode === "apply"
      ? "approval,expiry,owner,password,snapshot"
      : "approval,owner";
  if (
    !input ||
    Object.keys(input).sort().join() !== keys ||
    input.approval !==
      [mode, STAGING.projectRef, STAGING.databaseId, STAGING.systemHash].join(
        ":",
      ) ||
    typeof input.owner !== "string" ||
    !input.owner ||
    input.owner.length > 1024 ||
    Array.from(input.owner as string).some(
      (ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127,
    )
  )
    deny();
  let action: Action;
  if (mode === "apply") {
    if (
      typeof input.password !== "string" ||
      input.password === input.owner ||
      typeof input.snapshot !== "string" ||
      typeof input.expiry !== "string"
    )
      deny();
    action = {
      mode,
      password: input.password,
      snapshot: input.snapshot,
      expiry: input.expiry,
    };
  } else if (mode === "verify" || mode === "inspect") action = { mode };
  else throw new Error("REFUSED");
  report.phase = "target";
  const url = stagingOwnerTarget(
    `postgresql://postgres.${STAGING.projectRef}:${encodeURIComponent(input.owner)}@${STAGING.host}:5432/postgres`,
    STAGING.host,
  );
  if (decodeURIComponent(url.password) !== input.owner) deny();
  if (
    createHash("sha256")
      .update(await readFile(STAGING.caFile))
      .digest("hex") !== STAGING.caSha256
  )
    deny();
  report.phase = "connect";
  pool = createDatabasePool(
    {
      nodeEnv: "production",
      databaseUrl: url.href,
      databaseTls: { mode: "verify-full", caFile: STAGING.caFile },
    },
    () => {
      failed = true;
    },
    { max: 1 },
    STAGING.caSha256,
  );
  attempted++;
  db = await pool.connect();
  db.on("error", () => {
    failed = true;
  });
  db.once("end", () => {
    ended = true;
  });
  report.phase = "tls";
  verifyStagingClientTls(db, url);
  report.tls = true;
  await freshStaging(db, action, report);
  report.phase = "cleanup";
} catch {
  failed = true;
} finally {
  try {
    db?.release(true);
    await pool?.end();
    if (db && !ended)
      await new Promise<void>((ok) => {
        const timer = setTimeout(ok, 1500);
        db!.once("end", () => {
          clearTimeout(timer);
          ok();
        });
      });
    report.close = Boolean(db && ended);
  } catch {
    failed = true;
  }
  const pass =
    !failed &&
    attempted === 1 &&
    report.close &&
    report.tls &&
    report.server &&
    report.readOnly &&
    report.samePid &&
    (mode === "apply"
      ? report.commit === "confirmed" &&
        report.history === 25 &&
        report.runtimeSafe
      : report.rollback === "confirmed" &&
        (mode === "verify"
          ? report.history === 25 && report.runtimeSafe
          : report.clean));
  process.stdout.write(
    JSON.stringify({
      result: pass ? "PASS" : "STOP",
      mode,
      projectRef: STAGING.projectRef,
      databaseId: STAGING.databaseId,
      offline: STAGING.offline,
      attempted,
      ...report,
    }) + "\n",
  );
  process.exitCode = pass ? 0 : 1;
}
