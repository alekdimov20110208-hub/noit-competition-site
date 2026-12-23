import { EnvironmentError } from "../config/environment-error.ts";
import { fileURLToPath } from "node:url";
import { binding } from "./release-target.ts";

// These are public identifiers, not credentials. The closed test namespace is
// deliberately unroutable. No mutable environment variable can change the pins.
const productionRef = "bdcjascqqvzmmlvabhgv";
const oldRef = "jlladwdqdillryyfvndo";
const oldUuid = "bce50118-4829-42e0-86cd-1cb41de8b1ba";
const testRef = "offlineonly000000000";
const validHash = (s: string) =>
  /^[0-9a-f]{64}$/.test(s) && new Set(s).size >= 10;
const ref: string = binding.projectRef;
const uuid: string = binding.databaseId;
const host: string = binding.host;
if (
  !validHash(binding.caSha256) ||
  !validHash(binding.systemHash) ||
  [productionRef, oldRef].includes(ref) ||
  uuid === oldUuid ||
  (binding.offline === true
    ? ref !== testRef ||
      uuid !== "bf94fb30-612a-4b6a-95ab-c7fcf88e2159" ||
      host !== "pg17.invalid"
    : binding.offline !== false ||
      ref === testRef ||
      !/^[a-z]{20}$/.test(ref) ||
      uuid !== "39a0dafe-0888-4d0a-96c0-a8afd54c7ed7" ||
      !/^aws-\d+-eu-central-1\.pooler\.supabase\.com$/.test(host))
)
  throw new EnvironmentError(
    "Invalid or forbidden clean staging release target.",
  );

export const STAGING = Object.freeze({
  ...binding,
  projectRef: ref,
  databaseId: uuid,
  host,
  productionRef,
  directHost: binding.offline ? `db.${ref}.invalid` : `db.${ref}.supabase.co`,
  caFile: fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts")
        ? "../../staging/fresh-ca.pem"
        : "../../../staging/fresh-ca.pem",
      import.meta.url,
    ),
  ),
  origin: "https://budograph-staging-d3.onrender.com",
  service: "srv-dbj45tg473hc73b4ecog",
});

export function assertStagingIdentity(projectRef: string, databaseId: string) {
  if (projectRef !== STAGING.projectRef || databaseId !== STAGING.databaseId)
    throw new EnvironmentError(
      "Staging requires the pinned clean staging project and UUID.",
    );
}

export function stagingOwnerTarget(value: string, verifiedHost: string) {
  try {
    const url = new URL(value);
    const direct = verifiedHost === STAGING.directHost;
    if (
      !["postgresql:", "postgres:"].includes(url.protocol) ||
      (!direct && verifiedHost !== STAGING.host) ||
      url.hostname !== verifiedHost ||
      decodeURIComponent(url.username) !==
        (direct ? "postgres" : `postgres.${STAGING.projectRef}`) ||
      !url.password ||
      (url.port && url.port !== "5432") ||
      url.pathname !== "/postgres" ||
      url.search ||
      url.hash ||
      /[\s\\?#]/.test(value) ||
      [oldRef, productionRef].some((v) =>
        decodeURIComponent(value).toLowerCase().includes(v),
      )
    )
      throw new Error();
    return url;
  } catch {
    throw new EnvironmentError(
      "Staging owner target refused before network I/O.",
    );
  }
}
