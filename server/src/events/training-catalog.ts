// SPDX-License-Identifier: GPL-3.0-only
// One browser-safe vocabulary. IDs are persisted, labels are presentation only.
import {
  resolveProfile,
  type DisciplineKey,
  type ProfileBinding,
} from "./domain-profiles.ts";
type Names = Record<string, readonly [bg: string, en: string]>;
export const practices = {
  "tai-jutsu": ["Тайджуцу", "Taijutsu"],
  jo: ["Джо", "Jo"],
  bokken: ["Бокен / Кен", "Bokken / Ken"],
  basic: ["Основи на айкидо", "Aikido basics"],
  tanto: ["Танто", "Tanto"],
  mixed: ["Смесена тренировка", "Mixed practice"],
  grading: ["Подготовка за изпит", "Grading preparation"],
  custom: ["По избор", "Custom"],
  kihon: ["Кихон", "Kihon"],
  kata: ["Ката", "Kata"],
  kumite: ["Кумите", "Kumite"],
  bunkai: ["Бункай / приложения", "Bunkai / applications"],
  conditioning: ["Физическа подготовка", "Conditioning"],
  technique: ["Боксова техника", "Boxing technique"],
  pads: ["Работа на лапи", "Pad work"],
  bags: ["Работа на чувал", "Bag work"],
  "ring-drills": ["Упражнения на ринг", "Ring drills"],
  "technical-sparring": ["Технически спаринг", "Technical sparring"],
  sparring: ["Спаринг", "Sparring"],
  "gi-technique": ["Техника с Ги", "Gi technique"],
  "nogi-technique": ["Техника без Ги", "No-Gi technique"],
  positional: ["Позиционни упражнения", "Positional drilling"],
  "positional-sparring": ["Позиционен спаринг", "Positional sparring"],
  rolling: ["Ролинг", "Rolling"],
  "open-mat": ["Свободна тренировка", "Open mat"],
  competition: ["Състезателна подготовка", "Competition preparation"],
} as const satisfies Names;
export const spaces = {
  dojo: ["Доджо", "Dojo"],
  hall: ["Зала", "Hall"],
  mat: ["Татами", "Mat zone"],
  ring: ["Ринг", "Ring"],
  bag: ["Зона с чували", "Bag area"],
  pad: ["Зона за лапи", "Pad area"],
  custom: ["Друга зона", "Other zone"],
} as const satisfies Names;
export const resources = {
  jo: practices.jo,
  bokken: practices.bokken,
  tanto: practices.tanto,
  shield: ["Щитове", "Kick shields"],
  protectors: ["Протектори", "Protective gear"],
  targets: ["Мишени", "Targets"],
  "pad-station": ["Станции за лапи", "Pad stations"],
  "bag-station": ["Станции с чувал", "Bag stations"],
  gloves: ["Чифтове ръкавици", "Pairs of gloves"],
  dummies: ["Манекени", "Grappling dummies"],
  bands: ["Ластици", "Resistance bands"],
  custom: ["Друг общ ресурс", "Custom shared resource"],
} as const satisfies Names;
export type PracticeType = keyof typeof practices;
export type EquipmentType = keyof typeof resources;
export type SpaceType = keyof typeof spaces;
export type Mode = "gi" | "no-gi";
export type GroupPolicy = {
  experience?: string;
  rank?: string;
  weightBand?: string;
  mode?: Mode;
};
export type SessionPolicy = GroupPolicy & {
  personalEquipment?: string;
  requiredSpace?: SpaceType;
  contact?: string;
  supervision?: string;
  policyConfirmed?: boolean;
};
export type Demand = {
  basis: "fixed" | "participant" | "group" | "perN";
  units: number;
  per?: number;
};
export type Booking = { poolId: string; quantity: number; demand?: Demand };
export type Operations = {
  kinds: readonly PracticeType[];
  spaces: readonly SpaceType[];
  resources: readonly EquipmentType[];
  attributes: readonly (keyof GroupPolicy)[];
  contact: boolean;
  supervised: readonly PracticeType[];
};
export const legacy: Operations = {
  kinds: ["tai-jutsu", "jo", "bokken"],
  spaces: [],
  resources: ["jo", "bokken"],
  attributes: [],
  contact: false,
  supervised: [],
};
export const contracts: Record<DisciplineKey, Operations> = {
  aikido: {
    ...legacy,
    kinds: [...legacy.kinds, "basic", "tanto", "mixed", "grading", "custom"],
    spaces: ["dojo", "hall", "mat", "custom"],
    resources: ["jo", "bokken", "tanto", "custom"],
    attributes: ["experience", "rank"],
  },
  karate: {
    ...legacy,
    kinds: [
      "kihon",
      "kata",
      "kumite",
      "bunkai",
      "conditioning",
      "grading",
      "custom",
    ],
    spaces: ["dojo", "hall", "mat", "custom"],
    resources: ["shield", "targets", "protectors", "bands", "custom"],
    attributes: ["experience", "rank"],
    contact: true,
  },
  boxing: {
    ...legacy,
    kinds: [
      "technique",
      "pads",
      "bags",
      "conditioning",
      "ring-drills",
      "technical-sparring",
      "sparring",
      "custom",
    ],
    spaces: ["hall", "ring", "bag", "pad", "custom"],
    resources: [
      "pad-station",
      "bag-station",
      "gloves",
      "protectors",
      "bands",
      "custom",
    ],
    attributes: ["experience", "weightBand"],
    supervised: ["technical-sparring", "sparring"],
  },
  bjj: {
    ...legacy,
    kinds: [
      "gi-technique",
      "nogi-technique",
      "positional",
      "positional-sparring",
      "rolling",
      "open-mat",
      "competition",
      "custom",
    ],
    spaces: ["mat", "hall", "dojo", "custom"],
    resources: ["dummies", "bands", "custom"],
    attributes: ["experience", "rank", "mode", "weightBand"],
  },
};
for (const item of [legacy, ...Object.values(contracts)]) {
  for (const list of Object.values(item))
    if (Array.isArray(list)) Object.freeze(list);
  Object.freeze(item);
}
Object.freeze(contracts);
export function operationsFor(binding?: ProfileBinding | null): Operations {
  if (binding == null) return legacy;
  const profile = resolveProfile(binding);
  if (!profile || profile.version !== 1) throw new Error("UNSUPPORTED_PROFILE");
  return contracts[profile.key];
}
export function trainingMode(kind: PracticeType): Mode | undefined {
  return kind === "gi-technique"
    ? "gi"
    : kind === "nogi-technique"
      ? "no-gi"
      : undefined;
}
// Templates have no inventory, people, confirmations or implicit reservations.
export function presets(contract: Operations) {
  return contract.kinds.map((kind) => {
    const suggested: Partial<Record<PracticeType, SpaceType>> = {
      jo: "dojo",
      kata: "dojo",
      pads: "pad",
      bags: "bag",
      "ring-drills": "ring",
      "gi-technique": "mat",
      "nogi-technique": "mat",
      rolling: "mat",
    };
    const equipment: Partial<Record<PracticeType, EquipmentType>> = {
      jo: "jo",
      bokken: "bokken",
      tanto: "tanto",
      pads: "pad-station",
      bags: "bag-station",
      kumite: "protectors",
    };
    return {
      kind,
      space: suggested[kind],
      equipment: equipment[kind],
      mode: trainingMode(kind),
    };
  });
}
