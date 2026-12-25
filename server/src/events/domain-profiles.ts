// SPDX-License-Identifier: GPL-3.0-only
// Shared with the organizer UI. Keep this module free of server dependencies.
export type ProfileBinding = Readonly<{ key: string; version: number }>;

type ProfileDefinition = ProfileBinding & {
  readonly name: Readonly<{ bg: string; en: string }>;
  readonly capabilities: Readonly<{
    classification: "available";
    seminarOperations: "available" | "planned";
  }>;
  // Only the existing seminar engine has a validated setting in v1.
  readonly configuration: Readonly<{ maxSeminarDays: number }> | null;
};

export const legacySeminarDayLimit = 100;
const operations = {
  capabilities: { classification: "available", seminarOperations: "available" },
  configuration: { maxSeminarDays: legacySeminarDayLimit },
} as const;
const definitions = [
  {
    key: "aikido",
    version: 1,
    name: { bg: "Айкидо", en: "Aikido" },
    capabilities: {
      classification: "available",
      seminarOperations: "available",
    },
    configuration: { maxSeminarDays: legacySeminarDayLimit },
  },
  {
    key: "karate",
    version: 1,
    name: { bg: "Карате", en: "Karate" },
    ...operations,
  },
  {
    key: "boxing",
    version: 1,
    name: { bg: "Бокс", en: "Boxing" },
    ...operations,
  },
  {
    key: "bjj",
    version: 1,
    name: { bg: "Бразилско жиу-жицу (BJJ)", en: "Brazilian Jiu-Jitsu (BJJ)" },
    ...operations,
  },
] as const satisfies readonly ProfileDefinition[];

export type DomainProfile = (typeof definitions)[number];
export type DisciplineKey = DomainProfile["key"];

function exactObject(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function validIdentity(value: Record<string, unknown>) {
  return (
    typeof value.key === "string" &&
    value.key.length <= 64 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.key) &&
    typeof value.version === "number" &&
    Number.isInteger(value.version) &&
    value.version > 0 &&
    value.version <= 2147483647
  );
}

// Structural reads deliberately preserve unknown stored versions. Writes must
// additionally resolve an exact catalog entry. Labels never identify a profile.
export function isProfileBinding(value: unknown): value is ProfileBinding {
  return exactObject(value, ["key", "version"]) && validIdentity(value);
}

function validName(value: unknown) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 100 &&
    value === value.trim() &&
    !/\p{Cc}/u.test(value)
  );
}

// One selectable definition per discipline in this catalog. Adding a revision
// requires an explicit selection policy and retaining old exact read bindings.
export function validateProfileCatalog(input: unknown): void {
  if (!Array.isArray(input) || !input.length)
    throw new Error("INVALID_PROFILE_CATALOG");
  const keys = new Set<string>();
  for (const entry of input) {
    if (
      !exactObject(entry, [
        "key",
        "version",
        "name",
        "capabilities",
        "configuration",
      ]) ||
      !validIdentity(entry) ||
      typeof entry.key !== "string" ||
      keys.has(entry.key) ||
      !exactObject(entry.name, ["bg", "en"]) ||
      !validName(entry.name.bg) ||
      !validName(entry.name.en) ||
      !exactObject(entry.capabilities, [
        "classification",
        "seminarOperations",
      ]) ||
      entry.capabilities.classification !== "available"
    ) {
      throw new Error("INVALID_PROFILE_DEFINITION");
    }
    const operational =
      ["aikido", "karate", "boxing", "bjj"].includes(entry.key) &&
      entry.version === 1;
    if (
      entry.capabilities.seminarOperations !==
        (operational ? "available" : "planned") ||
      (operational
        ? !exactObject(entry.configuration, ["maxSeminarDays"]) ||
          entry.configuration.maxSeminarDays !== legacySeminarDayLimit
        : entry.configuration !== null)
    ) {
      throw new Error("INVALID_PROFILE_CAPABILITIES");
    }
    keys.add(entry.key);
  }
}

validateProfileCatalog(definitions);
for (const definition of definitions) {
  Object.freeze(definition.name);
  Object.freeze(definition.capabilities);
  if (definition.configuration) Object.freeze(definition.configuration);
  Object.freeze(definition);
}
export const domainProfiles = Object.freeze(definitions);

export function resolveProfile(value: unknown): DomainProfile | undefined {
  if (!isProfileBinding(value)) return undefined;
  return domainProfiles.find(
    (profile) => profile.key === value.key && profile.version === value.version,
  );
}

// An absent binding retains the legacy engine and all its independent guards.
// An unrecognized binding never falls back to legacy or a newer engine.
export function permitsSeminar(
  binding: ProfileBinding | null | undefined,
): boolean {
  return (
    binding == null ||
    resolveProfile(binding)?.capabilities.seminarOperations === "available"
  );
}

// PH04 and the synthetic preview have a narrower contract than planning.
export function permitsAikido(binding: ProfileBinding | null | undefined) {
  return (
    binding == null ||
    (binding.version === 1 && resolveProfile(binding)?.key === "aikido")
  );
}
