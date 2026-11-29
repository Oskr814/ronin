import { SCOPES, type Scope } from '@platform/agents/scope.js';
import type { Outcome } from './outcomes.js';

// Métricas → Autonomía (#739): per app, how its merged changes came out by
// scope, how the estimate before the code compared with the diff, and how
// often the diff went past the technical proposal. What a dev looks at to
// decide whether a scope is ready to need less review.

type ByScope = Record<Scope, number>;
const zero = (): ByScope => ({ A1: 0, A2: 0, A3: 0, A4: 0 });

export interface AppAutonomy {
  app: string;
  total: number;
  // By the diff's scope.
  byScope: ByScope;
  // Portal requests with an estimate: estimated → actual.
  matrix: Record<Scope, ByScope>;
  estimated: number;
  // Estimated lower than the diff turned out: the costly mistake.
  under: number;
  over: number;
  // The diff touched what the technical proposal didn't name.
  deviations: number;
}

export interface AutonomyView {
  apps: AppAutonomy[];
  recent: Outcome[];
}

const MAX_RECENT = 30;

export function computeAutonomy(outcomes: Outcome[]): AutonomyView {
  const apps = new Map<string, AppAutonomy>();
  for (const o of outcomes) {
    const key = o.app ?? '(sin aplicación)';
    const a =
      apps.get(key) ??
      ({
        app: key,
        total: 0,
        byScope: zero(),
        matrix: { A1: zero(), A2: zero(), A3: zero(), A4: zero() },
        estimated: 0,
        under: 0,
        over: 0,
        deviations: 0,
      } satisfies AppAutonomy);
    a.total++;
    a.byScope[o.actual]++;
    if (o.estimated) {
      a.estimated++;
      a.matrix[o.estimated][o.actual]++;
      const diff = SCOPES.indexOf(o.actual) - SCOPES.indexOf(o.estimated);
      if (diff > 0) a.under++;
      if (diff < 0) a.over++;
    }
    if (o.deviation) a.deviations++;
    apps.set(key, a);
  }

  return { apps: [...apps.values()].sort((x, y) => y.total - x.total || x.app.localeCompare(y.app)), recent: outcomes.slice(0, MAX_RECENT) };
}

// When a scope of an app is ready to need less review (#739): its own cases
// (any source), most of them clean (the diff didn't go past the proposal
// nor above the estimate), and, from shadow, a dev who agreed with what
// ronin would have done. ronin only says so; a person raises the level.
export const READY_CASES = 15;
export const READY_SHARE = 0.9;

export interface Shadowed {
  app: string;
  scope: Scope;
  request: number;
  // Undefined while it waits for a dev's decision.
  agreed?: boolean;
}

// A case that keeps a scope from being ready, to open and look at: a merged
// change that came out bigger than estimated or went past its proposal, or a
// request in shadow where the dev decided otherwise.
export interface Miss {
  pr?: number;
  request?: number;
  why: string;
}

export interface Readiness {
  app: string;
  scope: Scope;
  level: string;
  cases: number;
  clean: number;
  shadowCases: number;
  shadowAgreed: number;
  // In shadow, still waiting for a dev.
  shadowPending: number;
  misses: Miss[];
  ready: boolean;
}

const short = (files: string[]) =>
  files
    .map((f) => f.split('/').at(-1))
    .slice(0, 3)
    .join(', ') + (files.length > 3 ? ` y ${files.length - 3} más` : '');

function missOf(o: Outcome): Miss | null {
  const bigger = o.estimated && SCOPES.indexOf(o.estimated) < SCOPES.indexOf(o.actual);
  if (!bigger && !o.deviation) return null;
  const why = [
    ...(bigger ? [`salió ${o.actual} y se estimó ${o.estimated}`] : []),
    ...(o.deviation ? [`tocó lo que la propuesta no nombraba: ${short([...o.deviation.zones, ...o.deviation.files])}`] : []),
  ].join('; ');

  return { pr: o.pr, ...(o.requestNumber ? { request: o.requestNumber } : {}), why };
}

// A change outside every app of ronin.app.json (only the API, say) can't
// have a level: levels are per app. It's left out here; Métricas still
// lists it among what merged.
export function readinessOf(all: Outcome[], levels: Array<{ app: string; scope: Scope; level: string }>, shadows: Shadowed[]): Readiness[] {
  const outcomes = all.filter((o) => o.app !== null);
  const apps = [...new Set([...outcomes.map((o) => o.app!), ...levels.map((l) => l.app)])].sort();

  return apps.flatMap((app) =>
    SCOPES.map((scope) => {
      const mine = outcomes.filter((o) => o.app === app && o.actual === scope);
      const misses = mine.map(missOf).filter((m): m is Miss => m !== null);
      const clean = mine.length - misses.length;
      const shadow = shadows.filter((s) => s.app === app && s.scope === scope);
      const decided = shadow.filter((s) => s.agreed !== undefined);
      const level = levels.find((l) => l.app === app && l.scope === scope)?.level ?? 'review';
      const enough = mine.length >= READY_CASES && clean >= READY_SHARE * mine.length;
      const agreed = decided.filter((s) => s.agreed).length;
      const shadowOk = level !== 'shadow' || (decided.length >= READY_CASES && agreed >= READY_SHARE * decided.length);
      const disagreed = decided.filter((s) => !s.agreed).map((s) => ({ request: s.request, why: 'el dev decidió distinto de lo que ronin habría hecho' }));

      return {
        app,
        scope,
        level,
        cases: mine.length,
        clean,
        shadowCases: decided.length,
        shadowAgreed: agreed,
        shadowPending: shadow.length - decided.length,
        misses: [...misses, ...disagreed],
        ready: enough && shadowOk && scope !== 'A4' && level !== 'free',
      };
    }),
  );
}
