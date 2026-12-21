import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { discoverMigrations, validateAppliedMigrations } from "./migrations.ts";
import { EnvironmentError } from "../config/env.ts";

export type Catalog = Record<string, unknown[]>;
export type CatalogEnvironment = "production" | "staging";
export interface ProductionContract {
  contractVersion: 2 | 3 | 4 | 5 | 6 | 7 | 8;
  application: string;
  states: string[];
  pins: { version: string; name: string; checksum: string }[];
  catalogs: Record<CatalogEnvironment, { file: string; sha256: string }>;
  migrationCatalogs: Record<string, Record<CatalogEnvironment, { file: string; sha256: string }>>;
}
interface ContractProfile {
  readonly targetCount: number;
  readonly targetVersion: string;
  readonly upgradePrefixes: readonly number[];
  readonly historicalPrefixes: readonly string[];
}
const profiles: Record<2 | 3 | 4 | 5 | 6 | 7 | 8, ContractProfile> = {
  2: { targetCount: 19, targetVersion: "0019", upgradePrefixes: [16,17,18,19], historicalPrefixes: ["0016","0017","0018"] },
  3: { targetCount: 20, targetVersion: "0020", upgradePrefixes: [16,17,18,19,20], historicalPrefixes: ["0016","0017","0018","0019"] },
  4: { targetCount: 21, targetVersion: "0021", upgradePrefixes: [16,17,18,19,20,21], historicalPrefixes: ["0016","0017","0018","0019","0020"] },
  5: { targetCount: 22, targetVersion: "0022", upgradePrefixes: [16,17,18,19,20,21,22], historicalPrefixes: ["0016","0017","0018","0019","0020","0021"] },
  6: { targetCount: 23, targetVersion: "0023", upgradePrefixes: [16,17,18,19,20,21,22,23], historicalPrefixes: ["0016","0017","0018","0019","0020","0021","0022"] },
  7: { targetCount: 24, targetVersion: "0024", upgradePrefixes: [16,17,18,19,20,21,22,23,24], historicalPrefixes: ["0016","0017","0018","0019","0020","0021","0022","0023"] },
  8: { targetCount: 25, targetVersion: "0025", upgradePrefixes: [16,17,18,19,20,21,22,23,24,25], historicalPrefixes: ["0016","0017","0018","0019","0020","0021","0022","0023","0024"] },
};
// Independent identities frozen from the approved pre-extension distribution.
// A self-consistent historical SQL/catalog repin is not an allowed extension.
const historicalPins = "295d9b9bdc0ce171826a37a9c94b35b1ca370babf224c70920deef8117cc932a";
const historicalCatalogs = "967895d6e2b55972abdb232c6aa39b9d4dfdec7f347e21dbbcf05f8c1c5403d1";
// Frozen accepted v3/20 identities, independently recorded before C1 edits.
const historicalTwentyPins = "1a055841055c01761feec7e61d6d44fef062682a38f972b443bb112af60bed2f";
const historicalTenCatalogs = "9f659b2b1bf360718f07ec7f3ba777c687fda4d914ab377636700fdc33ba8fdf";
// Frozen accepted v4/21 identities before the management extension.
const historicalTwentyOnePins = "52a6c82607c775f602bba58b23fe3b10b9c2a44a3b9b21e06c2bdde6877e6f6c";
const historicalTwelveCatalogs = "effb794b434ccda76111c27911e188d915f6ff71606f1b83e3734cb1a84132b3";
// Accepted v5/22 identities frozen before 03D.1A. New target bytes came from
// genuine disposable PG17 only after the independent structural/ACL oracles.
const historicalTwentyTwoPins = "7ea8fbaa4daa77291a7cfb3698bcbfe8ab8205cab50bc0b8f62b2d4019049707";
const historicalFourteenCatalogs = "e7110baf40a674e1bd05767202eb4dffa0e5f57e64dd50acda936e4447853633";
const participationMigration = "3670116d5e0e4d79046c549ebad9275c4fd8185f12bf21b6d3622ec0971b74ec";
const participationCatalogs = {
  production: "c998bfd1f59b4d043fbad5713ce4c0b4f454717b2b13a134d4243e3345fae55c",
  staging: "57b22295e15b3d079089559e9c0c51ceddeb5af45a02d924d7254974e9edc60f",
};
// Accepted v6/23 prefix and genuine owned-PG v7/24 targets.
const historicalTwentyThreePins = "2ab1609cbb9d12eb7e02e2dc872c9401e7ab7ca49bb4dd01a009b6b738065d5d";
const lifecycleMigration = "a0c9c9718f9c821b7ea444006f8bab9d1ebc3fbc120cb82df5e281619eecf118";
const lifecycleCatalogs = {
  production: "04be85940de6edd6b41fe5d56e5cf61180ca04a70af5ee46e347dbae07c806b3",
  staging: "2df03de760fd28ecc8d9db4b020cb4381edbebd6b043abf3fc0430edad4afdd9",
};
const publicationMigration = "736372707783684cddc2f0006ece5a03087963c89ca1672b5de540be953bfeb4";
const publicationCatalogs = {
  production: "fd907eba0ab0f0ee89b4c718b22bd08cf7496ab91dbceab4fd98d96cb2821087",
  staging: "a8c59bd1db4c37d998acd1f1bc79d5c4a6d3683fe19f9775100244a5544f590e",
};
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

// Flat canonical inventories; no implicit downgrade or runtime migration.
export async function readProductionContract(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.some(e => e.isDirectory() || e.isSymbolicLink()))
    throw new EnvironmentError("Canonical migration distribution must be flat regular files without duplicate subdirectories.");
  const manifest = JSON.parse(await readFile(join(directory, "production-manifest.json"), "utf8")) as ProductionContract;
  if (!manifest || (manifest.contractVersion !== 2 && manifest.contractVersion !== 3 && manifest.contractVersion !== 4 && manifest.contractVersion !== 5 && manifest.contractVersion !== 6 && manifest.contractVersion !== 7 && manifest.contractVersion !== 8))
    throw new EnvironmentError("An exact supported migration contract version is required.");
  const profile = profiles[manifest.contractVersion];
  const files = await discoverMigrations(directory);
  if (!Array.isArray(manifest.pins) || manifest.pins.length !== profile.targetCount ||
      files.length !== profile.targetCount || !Array.isArray(manifest.states) ||
      JSON.stringify(manifest.states) !== JSON.stringify([profile.targetVersion]) ||
      manifest.pins.some((pin, i) => !pin || pin.version !== String(i + 1).padStart(4, "0") ||
        typeof pin.name !== "string" || typeof pin.checksum !== "string" || !/^[a-f0-9]{64}$/.test(pin.checksum)))
    throw new EnvironmentError("The exact canonical versioned migration inventory is required.");
  if (hash(JSON.stringify(manifest.pins.slice(0, 19).map(p => [p.version,p.name,p.checksum]))) !== historicalPins ||
      (profile.targetCount >= 20 && manifest.pins[19]?.name !== "0020_participant_portal_intake.sql"))
    throw new EnvironmentError("Historical 0001-0019 pin identity changed; STOP.");
  if (manifest.contractVersion >= 4 && (hash(JSON.stringify(manifest.pins.slice(0,20).map(p => [p.version,p.name,p.checksum]))) !== historicalTwentyPins ||
      manifest.pins[20]?.name !== "0021_participant_portal_access.sql"))
    throw new EnvironmentError("Accepted 0001-0020 pin identity changed; STOP.");
  if (manifest.contractVersion >= 5 && (hash(JSON.stringify(manifest.pins.slice(0,21).map(p => [p.version,p.name,p.checksum]))) !== historicalTwentyOnePins ||
      manifest.pins[21]?.name !== "0022_participant_management.sql"))
    throw new EnvironmentError("Accepted 0001-0021 pin identity changed; STOP.");
  if (manifest.contractVersion >= 6 && (hash(JSON.stringify(manifest.pins.slice(0,22).map(p => [p.version,p.name,p.checksum]))) !== historicalTwentyTwoPins ||
      manifest.pins[22]?.name !== "0023_operational_participation.sql" || manifest.pins[22]?.checksum !== participationMigration))
    throw new EnvironmentError("Accepted 0001-0022 prefix or exact 0023 pin changed; STOP.");
  if (manifest.contractVersion >= 7 && (hash(JSON.stringify(manifest.pins.slice(0,23).map(p=>[p.version,p.name,p.checksum]))) !== historicalTwentyThreePins ||
      manifest.pins[23]?.name !== "0024_participant_lifecycle.sql" || manifest.pins[23]?.checksum !== lifecycleMigration ||
      (["production","staging"] as const).some(env=>(manifest.contractVersion===7 ? manifest.catalogs : manifest.migrationCatalogs?.["0024"])?.[env]?.sha256!==lifecycleCatalogs[env])))
    throw new EnvironmentError("Accepted v6/23 prefix or exact v7/24 target pin changed; STOP.");
  if (manifest.contractVersion === 8 && (
      hash(JSON.stringify(manifest.pins.slice(0,24).map(p=>[p.version,p.name,p.checksum]))) !==
        "e44d448ff6817d9ac4c65fb93185586979631acd3ae424773f6b0a428dfd199c" ||
      manifest.pins[24]?.name !== "0025_participant_publication.sql" ||
      manifest.pins[24]?.checksum !== publicationMigration ||
      (["production","staging"] as const).some(env=>manifest.catalogs?.[env]?.sha256!==publicationCatalogs[env])))
    throw new EnvironmentError("Accepted v7/24 prefix or exact v8/25 target pin changed; STOP.");
  if (validateAppliedMigrations(files, manifest.pins).length)
    throw new EnvironmentError("Production migration manifest is incomplete.");
  if (JSON.stringify(Object.keys(manifest.migrationCatalogs ?? {}).sort()) !==
      JSON.stringify(profile.historicalPrefixes))
    throw new EnvironmentError("Exact historical catalog prefixes are required.");
  const historical = ["0016","0017","0018","0019"].flatMap(v =>
    (["production","staging"] as const).map(env => {
      const pin = (v === "0019" && manifest.contractVersion === 2 ? manifest.catalogs : manifest.migrationCatalogs?.[v])?.[env];
      return [v,env,pin?.file,pin?.sha256];
    }));
  if (hash(JSON.stringify(historical)) !== historicalCatalogs)
    throw new EnvironmentError("Historical catalog pin identity changed; STOP.");
  if (manifest.contractVersion >= 4) {
    const ten = [...historical,...(["production","staging"] as const).map(env => {
      const pin=manifest.migrationCatalogs["0020"]?.[env];return ["0020",env,pin?.file,pin?.sha256];
    })];
    if (hash(JSON.stringify(ten)) !== historicalTenCatalogs)
      throw new EnvironmentError("Accepted ten historical catalog identities changed; STOP.");
    if (manifest.contractVersion >= 5) {
      const twelve = [...ten,...(["production","staging"] as const).map(env => {
        const pin=manifest.migrationCatalogs["0021"]?.[env];return ["0021",env,pin?.file,pin?.sha256];
      })];
      if (hash(JSON.stringify(twelve)) !== historicalTwelveCatalogs)
        throw new EnvironmentError("Accepted twelve historical catalog identities changed; STOP.");
      if (manifest.contractVersion >= 6) {
        const fourteen = [...twelve,...(["production","staging"] as const).map(env => {
          const pin=manifest.migrationCatalogs["0022"]?.[env];return ["0022",env,pin?.file,pin?.sha256];
        })];
        if (hash(JSON.stringify(fourteen)) !== historicalFourteenCatalogs ||
            (["production","staging"] as const).some(env=>(manifest.contractVersion === 6 ? manifest.catalogs : manifest.migrationCatalogs["0023"])?.[env]?.sha256!==participationCatalogs[env]))
          throw new EnvironmentError("Accepted fourteen prefixes or exact 0023 catalog pins changed; STOP.");
      }
    }
  }
  async function reference(pin: { file: string; sha256: string } | undefined, filename: string) {
    if (pin?.file !== filename || typeof pin.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(pin.sha256))
      throw new EnvironmentError("Production catalog reference pin is invalid.");
    const bytes = await readFile(join(directory, pin.file));
    if (hash(bytes) !== pin.sha256)
      throw new EnvironmentError("Production catalog reference checksum mismatch.");
    const catalog: unknown = JSON.parse(bytes.toString("utf8"));
    const keys = ["tables","columns","constraints","indexes","policies","functions","triggers","defaults","triggerModes","indexStates"];
    if (!catalog || typeof catalog !== "object" || Object.keys(catalog).length !== keys.length ||
        keys.some(key => !Array.isArray((catalog as Catalog)[key])))
      throw new EnvironmentError("Production catalog reference structure is invalid.");
    return catalog as Catalog;
  }
  const catalogs = {} as Record<CatalogEnvironment, Catalog>;
  const migrationCatalogs: Record<string, Record<CatalogEnvironment, Catalog>> = {};
  for (const environment of ["production","staging"] as const)
    catalogs[environment] = await reference(manifest.catalogs?.[environment],
      manifest.contractVersion === 2 ? `catalog-${environment}.json` : `catalog-${profile.targetVersion}-${environment}.json`);
  for (const version of profile.historicalPrefixes) {
    migrationCatalogs[version] = {} as Record<CatalogEnvironment, Catalog>;
    for (const environment of ["production","staging"] as const)
      migrationCatalogs[version][environment] = await reference(manifest.migrationCatalogs?.[version]?.[environment],
        version === "0019" ? `catalog-${environment}.json` : `catalog-${version}-${environment}.json`);
  }
  if (manifest.contractVersion >= 4) {
    const allowed = new Set(["production-manifest.json",...manifest.pins.map(p=>p.name),
      ...Object.values(manifest.catalogs).map(p=>p.file),...Object.values(manifest.migrationCatalogs).flatMap(v=>Object.values(v).map(p=>p.file))]);
    if (entries.some(e => /\.(?:sql|json)$/i.test(e.name) && !allowed.has(e.name)))
      throw new EnvironmentError("Exact canonical SQL/JSON inventory required; extra files refused.");
  }
  return { manifest, files, catalogs, migrationCatalogs, profile };
}
