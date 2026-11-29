// SPDX-License-Identifier: GPL-3.0-only
// Node admission adapter. Browser callers must not import this module.
import { validateSeminarSnapshot } from './validation.ts';
import { evaluateAdmittedProgram, finish } from './program-evaluate.ts';
import type { ProgramEvaluation } from './program-types.ts';
export { canonicalProgramJson } from './program-evaluate.ts';
export type { ProgramEvaluation, ProgramFinding, ReasonCode, Rule } from './program-types.ts';
export function evaluateProgram(input: unknown): ProgramEvaluation {
  const admitted=validateSeminarSnapshot(input);
  if (!admitted.ok) return finish([{rule:['INVALID_INTERVAL','OUTSIDE_EVENT','INVALID_DATE'].includes(admitted.error.code)?'R02':'R01',code:'STRUCTURAL_INPUT',status:'invalid_input',sessionIds:[],entityIds:[],policyRef:'not-evaluated',explanation:'Snapshot rejected by the accepted DS02.1 structural validator.',structuralError:admitted.error}],true);
  return evaluateAdmittedProgram(admitted.value);
}
