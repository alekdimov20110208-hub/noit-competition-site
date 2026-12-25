// SPDX-License-Identifier: GPL-3.0-only
// Shared closed vocabulary. A field can describe a declaration or interest,
// never the organizer's approval, eligibility or an inventory allocation.
import {
  resolveProfile,
  type DisciplineKey,
  type ProfileBinding,
} from "./domain-profiles.ts";
import { contracts, practices, type PracticeType } from "./training-catalog.ts";

export const levels = {
  beginner: ["Начинаещ", "Beginner"],
  regular: ["С опит", "Experienced"],
  advanced: ["Напреднал", "Advanced"],
} as const;
export const modes = {
  gi: ["Ги", "Gi"],
  "no-gi": ["Без Ги", "No-Gi"],
  either: ["Който и да е от двата", "Either mode"],
} as const;
export const states = {
  off: ["Изключено", "Off"],
  optional: ["По избор", "Optional"],
  required: ["Задължително", "Required"],
} as const;
export const fields = {
  experience: {
    type: "select",
    label: ["Тренировъчен опит", "Training experience"],
    role: "declaration",
    choices: levels,
  },
  rank: {
    type: "text",
    label: ["Степен според клуба", "Rank used by your club"],
    role: "declaration",
    max: 32,
  },
  mode: {
    type: "select",
    label: ["Предпочитан режим", "Preferred mode"],
    role: "preference",
    choices: modes,
  },
  interests: {
    type: "multiple",
    label: ["Интерес към занятия", "Training interests"],
    role: "preference",
    choices: practices,
  },
} as const;
export type FieldId = keyof typeof fields;
export const fieldIds = Object.keys(fields) as FieldId[];
export type FieldState = keyof typeof states;
export type SportPolicy = Record<FieldId, FieldState> & {
  version: 1;
  profileVersion: 1;
  options: PracticeType[];
};
export interface Answers {
  experience?: keyof typeof levels;
  mode?: keyof typeof modes;
  rank?: string;
  interests?: PracticeType[];
}
export function registrationKey(
  binding: ProfileBinding | null | undefined,
): DisciplineKey | undefined {
  const profile = resolveProfile(binding);
  return profile?.version === 1 && Object.hasOwn(contracts, profile.key)
    ? profile.key
    : undefined;
}
export function visibleFields(key: DisciplineKey, modeGroups: boolean) {
  return fieldIds.filter((id) =>
    id === "mode"
      ? key === "bjj" && modeGroups
      : id !== "rank" || contracts[key].attributes.includes("rank"),
  );
}
export function defaultPolicy(
  key: DisciplineKey,
  offered: readonly PracticeType[],
  modeGroups: boolean,
): SportPolicy {
  return {
    version: 1,
    profileVersion: 1,
    experience: "optional",
    rank: "off",
    mode: key === "bjj" && modeGroups ? "optional" : "off",
    interests: "optional",
    options: [...new Set(offered)].sort(),
  };
}
export function modeMatches(request: Answers["mode"], group?: string) {
  return request === undefined || request === "either" || request === group;
}
export function validAnswers(
  policy: SportPolicy | undefined,
  answers: Answers | undefined,
) {
  if (!policy || !answers) return !policy && !answers;
  return fieldIds.every((id) => {
    const value = answers[id];
    if (value === undefined) return policy[id] !== "required";
    if (policy[id] === "off") return false;
    switch (id) {
      case "experience":
        return (
          !!answers.experience && Object.hasOwn(levels, answers.experience)
        );
      case "rank":
        return (
          !!answers.rank?.trim() &&
          [...answers.rank].length <= fields.rank.max &&
          !/[\p{Cc}\p{Cf}]/u.test(answers.rank)
        );
      case "interests":
        return (
          !!answers.interests?.length &&
          new Set(answers.interests).size === answers.interests.length &&
          answers.interests.every((k) => policy.options.includes(k))
        );
      case "mode":
        return !!answers.mode && Object.hasOwn(modes, answers.mode);
    }
  });
}
