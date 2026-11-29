import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { discoverMigrations, validateAppliedMigrations } from "./migrations.ts";
import { EnvironmentError } from "../config/env.ts";

export type Catalog = Record<string, unknown[]>;
export type CatalogEnvironment = "production" | "staging";
export interface ProductionContract {
  contractVersion: 2;
  application: string;
  pins: { version: string; name: string; checksum: string }[];
  catalogs: Record<CatalogEnvironment, { file: string; sha256: string }>;
  migrationCatalogs: Record<string, Record<CatalogEnvironment, { file: string; sha256: string }>>;
}

// The reviewed manifest is the sole deployment inventory. SQL is deliberately
// canonical and flat: the transactional runner needs no special directory path.
export async function readProductionContract(directory: string) {
  if ((await readdir(directory,{withFileTypes:true})).some(entry=>entry.isDirectory() || entry.isSymbolicLink()))
    throw new EnvironmentError("Canonical migration distribution must be flat regular files without duplicate subdirectories.");
  const manifest = JSON.parse(await readFile(join(directory, "production-manifest.json"), "utf8")) as ProductionContract;
  const files = await discoverMigrations(directory);
  if (manifest.contractVersion !== 2 || !Array.isArray(manifest.pins) ||
    manifest.pins.length !== 19 || files.length !== manifest.pins.length ||
    manifest.pins.some((pin, i) => pin.version !== String(i + 1).padStart(4, "0")))
    throw new EnvironmentError("The exact canonical BudoGraph 2.0 migration contract is required.");
  if (validateAppliedMigrations(files, manifest.pins).length)
    throw new EnvironmentError("Production migration manifest is incomplete.");
  async function reference(pin: {file: string; sha256: string} | undefined, filename: string) {
    if (pin?.file !== filename || !/^[a-f0-9]{64}$/.test(pin.sha256))
      throw new EnvironmentError("Production catalog reference pin is invalid.");
    const bytes = await readFile(join(directory, pin.file));
    if (createHash("sha256").update(bytes).digest("hex") !== pin.sha256)
      throw new EnvironmentError("Production catalog reference checksum mismatch.");
    const catalog: unknown = JSON.parse(bytes.toString("utf8"));
    const keys = ["tables", "columns", "constraints", "indexes", "policies", "functions", "triggers", "defaults", "triggerModes", "indexStates"];
    if (!catalog || typeof catalog !== "object" || Object.keys(catalog).length !== keys.length ||
      keys.some(key => !Array.isArray((catalog as Catalog)[key])))
      throw new EnvironmentError("Production catalog reference structure is invalid.");
    return catalog as Catalog;
  }
  const catalogs = {} as Record<CatalogEnvironment, Catalog>;
  const migrationCatalogs: Record<string, Record<CatalogEnvironment, Catalog>> = {};
  for (const environment of ["production", "staging"] as const)
    catalogs[environment] = await reference(manifest.catalogs?.[environment], `catalog-${environment}.json`);
  for (const version of ["0016", "0017", "0018"]) {
    migrationCatalogs[version] = {} as Record<CatalogEnvironment, Catalog>;
    for (const environment of ["production", "staging"] as const)
      migrationCatalogs[version][environment] = await reference(manifest.migrationCatalogs?.[version]?.[environment], `catalog-${version}-${environment}.json`);
  }
  return { manifest, files, catalogs, migrationCatalogs };
}
