// SPDX-License-Identifier: GPL-3.0-only
import fixture from '../fixtures/canonical-seminar.json' with { type: 'json' };
import { parseSeminarJson } from './validation.ts';
import type { SeminarSnapshot } from './types.ts';
const templateJson = JSON.stringify(fixture);
/** Fresh, detached and deeply frozen. No clock, random IDs or external IO. */
export function createCanonicalSeminar(): SeminarSnapshot {
  const parsed = parseSeminarJson(templateJson);
  if (!parsed.ok) throw new Error(`Invalid bundled synthetic fixture: ${parsed.error.code} at ${parsed.error.path}`);
  return parsed.value;
}
