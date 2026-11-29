import { config } from '@platform/config/config.js';
import { zonesTouched, type Zone, type ZoneLevel } from './zones.js';

// The scope of a change (#739): what ronin may take without handing it to
// the team, decided by rules over facts, never by an agent picking a label.
//
//   A1 · Menor: hours, on something that exists.
//   A2 · Acotado: something new but contained (a screen, a route, an
//        endpoint), a shared component, or more files than a small change.
//   A3 · Estructural: the schema, a dependency, an integration, a careful zone.
//   A4 · Del equipo: a team zone, or what nobody could find.
//
// The facts come from two places: the technical proposal an agent writes
// before the code (what it plans to touch), and the diff of what was done.
// The first only picks the path; the second decides (part 5).

export type Scope = 'A1' | 'A2' | 'A3' | 'A4';
export const SCOPES: readonly Scope[] = ['A1', 'A2', 'A3', 'A4'];

// The technical side of a proposal: what the agent plans to touch, before
// any code (its keys in English, #738).
export interface TechnicalProposal {
  files: string[];
  creates: { screen: boolean; route: boolean; endpoint: boolean };
  schema: boolean;
  dependencies: string[];
  integrations: string[];
  approach: string;
  // False: a business rule nobody defined (it goes to an interview, not
  // to the team).
  ruleDefined: boolean;
  // False: it couldn't find where the change goes.
  found: boolean;
}

// What a change is, in facts: from a technical proposal or from a diff.
export interface ChangeFacts {
  files: string[];
  creates: boolean;
  schema: boolean;
  dependencies: boolean;
  integrations: boolean;
  found: boolean;
}

export interface ScopeReading {
  scope: Scope;
  // Why, in short words a dev reads: «zona del equipo: Auth/** (inicio de sesión)».
  reasons: string[];
}

// A small change touches this many files at most (tests and assets apart).
export const MAX_SMALL_FILES = 10;

// What doesn't count toward the size of a change: tests, stories, assets
// and lockfiles. A dependency is read from its manifest, not its lockfile.
const NOT_CODE =
  /(^|\/)(__tests__|tests?|e2e|[^/]*\.Tests?)\/|\.(test|spec|stories)\.[^/]+$|Tests?\.cs$|\.(svg|png|jpe?g|gif|ico|webp|snap)$|(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/;
// Nor what's generated or ronin's own: a .NET project's documentation file
// (<Project>/<Project>.xml, rebuilt with any comment of the API), and the
// specs ronin writes under its folder.
const GENERATED = /(^|\/)([^/]+)\/\2\.xml$/;

export const countsAsCode = (path: string): boolean => !NOT_CODE.test(path) && !GENERATED.test(path) && !path.startsWith(`${config.specDir}/`);

const LEVEL_WORD: Record<ZoneLevel, string> = { team: 'zona del equipo', careful: 'zona de cuidado', shared: 'zona compartida' };

export function scopeOf(facts: ChangeFacts, zones: Zone[]): ScopeReading {
  const code = facts.files.filter(countsAsCode);
  const hits = zonesTouched(code, zones);
  const zoneReasons = (level: ZoneLevel) =>
    hits.filter((h) => h.zone.level === level).map((h) => `${LEVEL_WORD[level]}: ${h.zone.glob}${h.zone.what ? ` (${h.zone.what})` : ''}`);

  const team = zoneReasons('team');
  if (!facts.found) team.unshift('no se encontró dónde va el cambio');
  if (team.length) return { scope: 'A4', reasons: team };

  const structural = [
    ...(facts.schema ? ['cambia el esquema de la base'] : []),
    ...(facts.dependencies ? ['agrega una dependencia'] : []),
    ...(facts.integrations ? ['cambia una integración'] : []),
    ...zoneReasons('careful'),
  ];
  if (structural.length) return { scope: 'A3', reasons: structural };

  const bounded = [
    ...(facts.creates ? ['crea una pantalla, una ruta o un endpoint'] : []),
    ...zoneReasons('shared'),
    ...(code.length > MAX_SMALL_FILES ? [`${code.length} archivos`] : []),
  ];
  if (bounded.length) return { scope: 'A2', reasons: bounded };

  return { scope: 'A1', reasons: [] };
}

export function proposalFacts(p: TechnicalProposal): ChangeFacts {
  return {
    files: p.files,
    creates: p.creates.screen || p.creates.route || p.creates.endpoint,
    schema: p.schema,
    dependencies: p.dependencies.length > 0,
    integrations: p.integrations.length > 0,
    found: p.found,
  };
}

const MAX_FILES = 200;
const MAX_TEXT = 1000;
const strings = (raw: unknown, max: number): string[] =>
  Array.isArray(raw)
    ? raw
        .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
        .map((x) => x.trim().slice(0, MAX_TEXT))
        .slice(0, max)
    : [];

// An agent's technical proposal, or null when it didn't write a usable
// one. What's missing counts as "no": the rules only ever go up with what
// the diff shows later.
export function parseTechnical(raw: unknown): TechnicalProposal | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const files = strings(r.files, MAX_FILES).map((f) => f.replace(/^\.\//, ''));
  const creates = (typeof r.creates === 'object' && r.creates !== null ? r.creates : {}) as Record<string, unknown>;
  if (!files.length && r.found !== false) return null;

  return {
    files,
    creates: { screen: creates.screen === true, route: creates.route === true, endpoint: creates.endpoint === true },
    schema: r.schema === true,
    dependencies: strings(r.dependencies, 50),
    integrations: strings(r.integrations, 20),
    approach: typeof r.approach === 'string' ? r.approach.trim().slice(0, MAX_TEXT) : '',
    ruleDefined: r.ruleDefined !== false,
    found: r.found !== false,
  };
}

export const higher = (a: Scope, b: Scope): Scope => (SCOPES.indexOf(a) >= SCOPES.indexOf(b) ? a : b);
