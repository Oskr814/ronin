import type { Snapshot } from '@apps/dashboard/src/api.js';
import { repoShort } from '../state.js';

type SlowTick = Snapshot['runner']['tick']['slow'][number];

// A repo whose tick goes over its target (#504): for the status bar's title
// and its Runner dropdown.
export const slowTickText = (slow: SlowTick) =>
  `${repoShort(slow.repo)}: ${Math.round(slow.p50Ms / 1000)} s${slow.githubCalls !== null ? ` y ${slow.githubCalls} llamadas a GitHub` : ''} de mediana en sus últimos ${slow.ticks} ticks sin agentes, y el objetivo es ≤ ${slow.budget.ms / 1000} s y ≤ ${slow.budget.githubCalls} llamadas`;
