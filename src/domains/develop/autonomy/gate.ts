import { higher, scopeOf, type Scope, type ScopeReading, type TechnicalProposal } from '@platform/agents/scope.js';
import type { Zone } from '@platform/agents/zones.js';
import { deviationOf, diffFacts } from './outcomes.js';
import type { Deviation, ReviewLevel } from './types.js';
import { allowed, LEVEL_NAME } from './levels.js';

// The gates a change of ronin's passes before it merges without a dev
// (#739), on the diff of its PR's head: the scope the diff shows can't be
// above the estimated one, the diff can't touch what the technical proposal
// didn't name, and the level has to be allowed for the diff's scope. One
// that fails goes back to a dev's review: nothing is blocked, ronin only
// stops going on by itself.

export interface Gate {
  pass: boolean;
  actual: ScopeReading;
  deviation: Deviation | null;
  // Why it didn't pass, in short words a dev reads.
  reasons: string[];
}

export function gateOf(input: {
  estimated: Scope;
  proposal: TechnicalProposal;
  level: ReviewLevel;
  files: Array<{ path: string; added: boolean }>;
  zones: Zone[];
}): Gate {
  const actual = scopeOf(diffFacts(input.files), input.zones);
  const deviation = deviationOf(
    input.proposal,
    input.files.map((f) => f.path),
    input.zones,
  );
  const reasons = [
    ...(higher(actual.scope, input.estimated) !== input.estimated
      ? [`el diff es ${actual.scope} y se estimó ${input.estimated}${actual.reasons.length ? ` (${actual.reasons.join(', ')})` : ''}`]
      : []),
    ...(deviation ? [`tocó lo que la propuesta técnica no nombraba: ${[...deviation.zones, ...deviation.files].slice(0, 4).join(', ')}`] : []),
    ...(!allowed(actual.scope, input.level) ? [`${actual.scope} no llega a «${LEVEL_NAME[input.level]}»`] : []),
  ];

  return { pass: reasons.length === 0, actual, deviation, reasons };
}
