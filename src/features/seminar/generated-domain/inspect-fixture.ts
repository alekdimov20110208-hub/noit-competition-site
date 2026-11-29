// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from '../bridge/browser-crypto.ts';
import { createCanonicalSeminar } from './fixture.ts';
const value = createCanonicalSeminar();
process.stdout.write(JSON.stringify({
  stage: 'DS02.1', validationScope: 'structural-only', synthetic: true,
  eventId: value.event.id, dates: [value.event.startDate, value.event.endDate],
  sessions: value.sessions.length, instructors: value.instructors.length,
  clubs: value.clubs.length, groups: value.groups.length, zones: value.zones.length,
  equipmentPools: value.equipmentPools.length, taskReferences: value.taskReferences.length,
  relationships: value.relationships.length,
  canonicalSha256: createHash('sha256').update(JSON.stringify(value)).digest('hex'),
  operationalChecks: 'NOT IMPLEMENTED', impactPropagation: 'NOT IMPLEMENTED',
  responseExecution: 'NOT IMPLEMENTED', ui: 'NOT IMPLEMENTED',
}, null, 2) + '\n');
