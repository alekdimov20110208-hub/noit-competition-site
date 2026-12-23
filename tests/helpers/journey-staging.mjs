// SPDX-License-Identifier: GPL-3.0-only
// Test-only adapter for the existing v8 staging catalog. It runs only in an
// independently witnessed disposable PG17 process with an ephemeral nonce.
// No network target is accepted here. No new SQL file or privilege is needed.
import assert from "node:assert/strict";
import { readProductionContract } from "../../server/src/db/production-contract.ts";
import { verifyProductionCatalog } from "../../server/src/db/production-catalog.ts";
import {
  createMetadataTable,
  validateAppliedMigrations,
} from "../../server/src/db/migrations.ts";
import {
  stagingFile,
  pinnedMigrations,
} from "../../server/src/staging/activation.ts";
import { STAGING } from "../../server/src/staging/target.ts";

export const testIdentity = Object.freeze({
  databaseId: STAGING.databaseId,
  projectRef: STAGING.projectRef,
  environment: "staging",
});

export async function provisionStaging(pool, dir, target, check) {
  assert.equal(target.host, "127.0.0.1");
  assert.match(target.identity.projectRef, /^local-journey-[0-9a-f]{12}$/);
  assert.equal(target.identity.projectRef, "local-" + process.env.PH01_CASE);
  assert.equal(target.stagingCatalog, true);
  assert.equal(testIdentity.projectRef, "hrgheeraknrcsasbrkxt");
  assert.equal(testIdentity.databaseId, "39a0dafe-0888-4d0a-96c0-a8afd54c7ed7");
  const contract = await readProductionContract(dir);
  const overlay = await stagingFile("identity-overlay.sql");
  const original = await pinnedMigrations(dir);
  assert.equal(contract.files.length, 25);
  assert.equal(original.length, 16);
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE");
    // pg_stat_ssl client_dn visibility may change under SET ROLE. Inspect
    // both roles in this same transaction and keep only booleans.
    await client.query("SET LOCAL ROLE postgres");
    const tls = await client.query(
      "SELECT ssl,client_dn IS NOT NULL AS client FROM pg_stat_ssl WHERE pid=pg_backend_pid()",
    );
    assert.deepEqual(tls.rows, [{ ssl: true, client: true }]);
    await client.query("SET LOCAL ROLE budograph_migrator");
    const visible = await client.query(
      "SELECT ssl,client_dn IS NOT NULL AS client FROM pg_stat_ssl WHERE pid=pg_backend_pid()",
    );
    const stream = client.connection.stream;
    check(
      "DB.tls-witness",
      stream.encrypted &&
        stream.authorized &&
        stream.remoteAddress === "127.0.0.1" &&
        stream.getPeerCertificate().fingerprint256 === target.certificate,
      { postgres: tls.rows[0], migrator: visible.rows[0] ?? null },
    );
    const witness = await client.query(
      `SELECT 1 WHERE current_database()='postgres' AND
      inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=$1 AND
      current_setting('noit.run_nonce')=$2 AND session_user='postgres' AND
      current_user='budograph_migrator' AND current_setting('server_version_num')='170012'
      AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='budograph_private')
      AND to_regclass('public.schema_migrations') IS NULL
      AND NOT EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p'))`,
      [target.port, target.nonce],
    );
    if (!witness.rowCount) {
      const parts = await client.query(
        `SELECT current_database()='postgres' AS db,inet_server_addr()='127.0.0.1'::inet AS ip,
        inet_server_port()=$1 AS port,current_setting('noit.run_nonce')=$2 AS nonce,session_user='postgres' AS owner,
        current_user='budograph_migrator' AS migrator,current_setting('server_version_num')='170012' AS pg,
        NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='budograph_private') AS empty,
        to_regclass('public.schema_migrations') IS NULL AS unseeded,
        NOT EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')) AS clean`,
        [target.port, target.nonce],
      );
      check("DB.empty-target", false, parts.rows[0]);
    }
    check("DB.local-only-staging-fixture", true, {
      network: "loopback",
      provider: false,
    });
    await client.query(
      "SET LOCAL transaction_timeout='120s'; SET LOCAL lock_timeout='3s'",
    );
    assert.equal(
      (
        await client.query(
          "SELECT pg_try_advisory_xact_lock($1,$2) locked",
          [0x4255444f, 0x47524150],
        )
      ).rows[0].locked,
      true,
    );
    await client.query(
      "SELECT set_config('budograph.verified_project_ref',$1,true),set_config('budograph.staging_database_id',$2,true)",
      [testIdentity.projectRef, testIdentity.databaseId],
    );
    await client.query(createMetadataTable);
    for (const [index, file] of contract.files.entries()) {
      await client.query("SET LOCAL search_path=public,pg_temp");
      await client.query(file.sql);
      assert.equal(
        (
          await client.query(
            "INSERT INTO public.schema_migrations (version,name,checksum) VALUES ($1,$2,$3)",
            [file.version, file.name, file.checksum],
          )
        ).rowCount,
        1,
      );
      const history = (
        await client.query(
          "SELECT version,name,checksum FROM public.schema_migrations ORDER BY version",
        )
      ).rows;
      assert.equal(
        validateAppliedMigrations(contract.files, history).length,
        24 - index,
      );
      if (file.version === "0016") {
        await verifyProductionCatalog(
          client,
          contract.migrationCatalogs["0016"].production,
        );
        await client.query(overlay);
      }
      if (index >= 15) {
        const reference =
          file.version === "0025"
            ? contract.catalogs.staging
            : contract.migrationCatalogs[file.version].staging;
        const { catalogSha256 } = await verifyProductionCatalog(
          client,
          reference,
        );
        check(
          "DB.staging." + file.version,
          /^[0-9a-f]{64}$/.test(catalogSha256),
          { catalogSha256 },
        );
      }
    }
    assert.equal((await client.query("COMMIT")).command, "COMMIT");
    check("DB.fresh-25", true);
  } finally {
    client.release(true);
  }
}
