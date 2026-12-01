import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

// The domain map of #825: where each file of src/domains/ goes, and which
// domains each one may import once it's there. The test compares today's
// imports with that map; what's outside it is in baseline.json and may only
// shrink, as the PRs of #831, #832 and #833 move the code.

export const SRC = resolve(import.meta.dirname, '..', '..', 'src');
const DOMAINS = join(SRC, 'domains');

// What each domain may import, besides platform/ and ui/. No cycles.
export const ALLOWED: Record<string, string[]> = {
  model: [],
  access: [],
  runtime: [],
  knowledge: ['runtime'],
  workspaces: ['model', 'access', 'runtime'],
  explorations: ['access', 'model', 'runtime', 'knowledge'],
  previews: ['access', 'model', 'runtime', 'knowledge'],
  review: ['access', 'model', 'runtime', 'knowledge'],
  develop: ['access', 'model', 'workspaces', 'runtime', 'knowledge', 'review'],
  spec: ['access', 'model', 'workspaces', 'runtime', 'knowledge'],
  deploys: ['access', 'model', 'workspaces', 'runtime'],
  meetings: ['access', 'model', 'workspaces'],
  portal: ['access', 'model', 'workspaces', 'runtime', 'knowledge', 'develop', 'spec', 'deploys'],
  metrics: ['access', 'model', 'workspaces', 'develop'],
};

// Where something goes that isn't a domain: the tablero's backend, platform/,
// or nowhere (it's deleted in #831).
export const APPS = 'apps';
export const PLATFORM = 'platform';
export const DELETED = 'deleted';

// Where each folder or file of src/domains/ goes (the table «De dónde a
// dónde» of the analysis). The longest path that matches wins.
export const DESTINATION: Record<string, string> = {
  access: 'access',
  autonomy: 'develop',
  commands: DELETED,
  'commands/auto-merge': 'develop',
  'commands/conflicts': 'develop',
  'commands/conflicts-worker': 'develop',
  'commands/spike': 'develop',
  'commands/prompts': 'develop',
  'commands/types': 'develop',
  'commands/prototype': 'spec',
  'commands/prototype-worker': 'spec',
  'commands/routes': APPS,
  deploys: 'deploys',
  explorations: 'explorations',
  'explorations/run-browser': 'runtime',
  'explorations/decisions': 'knowledge',
  follows: APPS,
  items: APPS,
  'items/routes/exploration': 'explorations',
  'items/service/exploration': 'explorations',
  knowledge: 'knowledge',
  'live-edit': 'previews',
  'live-edit/checkout': PLATFORM,
  meetings: 'meetings',
  metrics: 'metrics',
  model: 'model',
  'model/workspaces': 'workspaces',
  'model/connections': 'workspaces',
  'model/run': DELETED,
  'model/mapping': DELETED,
  'model/apply': DELETED,
  'model/github-read': DELETED,
  'model/recorder': DELETED,
  'model/summary': DELETED,
  outbox: 'model',
  planner: 'develop',
  portal: 'portal',
  'portal/accounts': 'access',
  'portal/password': 'access',
  'portal/session': 'access',
  'portal/send-link': 'access',
  'portal/app-run': 'runtime',
  presentations: 'review',
  previews: 'previews',
  'product-app': 'runtime',
  review: 'review',
  runs: APPS,
  'runs/data': PLATFORM,
  'runs/evidence': 'runtime',
  settings: 'workspaces',
  'settings/users': 'access',
  'settings/access': 'access',
  'settings/claude-accounts': 'access',
  'settings/autonomy': 'develop',
  slices: 'develop',
  'slices/stack': 'model',
  'slices/spec-content': 'spec',
  'slices/spec-flow': 'spec',
  'slices/spec-revise': DELETED,
  spec: 'spec',
  updates: 'deploys',
  work: 'model',
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'vendor' ? [] : files(path);

    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

// Where a file of src/ goes: a domain, APPS, PLATFORM or DELETED. Undefined
// for a file of src/domains/ the map doesn't cover.
export function destination(file: string): string | undefined {
  const path = relative(SRC, file).replace(/\.tsx?$/, '');
  if (!path.startsWith('domains/')) return path.startsWith('apps/') ? APPS : PLATFORM;

  const parts = path.slice('domains/'.length).split('/');
  for (let n = parts.length; n > 0; n--) {
    const found = DESTINATION[parts.slice(0, n).join('/')];
    if (found) return found;
  }

  return undefined;
}

const toTs = (path: string) => [path.replace(/\.js$/, '.ts'), path.replace(/\.js$/, '.tsx')].find((p) => existsSync(p)) ?? path;

function imported(file: string): string[] {
  const text = readFileSync(file, 'utf8');

  return [...text.matchAll(/(?:from|import\(|vi\.mock\()\s*'((?:\.{1,2}|@(?:apps|domains|platform|ui))\/[^']+)'/g)].map(([, spec]) =>
    toTs(spec.startsWith('@') ? join(SRC, spec.slice(1)) : resolve(dirname(file), spec)),
  );
}

// Each import of src/ that falls outside the map, as «from → to», both
// relative to src/. Tests included: they move with their domain. What's
// deleted in #831 doesn't count, nor what apps/ imports.
export function outside(): string[] {
  const found = new Set<string>();
  for (const file of files(DOMAINS)) {
    const from = destination(file);
    if (from === undefined || from === DELETED || from === APPS) continue;

    for (const target of imported(file)) {
      const to = destination(target);
      if (to === undefined || to === DELETED || to === from || to === PLATFORM || relative(SRC, target).startsWith('ui/')) continue;

      const allowed = from !== PLATFORM && to !== APPS && ALLOWED[from]?.includes(to);
      if (!allowed) found.add(`${relative(SRC, file)} → ${relative(SRC, target)}`);
    }
  }

  return [...found].sort();
}

// The files of src/domains/ the map doesn't cover.
export function unmapped(): string[] {
  return files(DOMAINS)
    .filter((file) => destination(file) === undefined)
    .map((file) => relative(SRC, file));
}

// A cycle in ALLOWED, as the domains that close it; empty if there's none.
export function cycle(): string[] {
  const state = new Map<string, 'open' | 'done'>();
  const visit = (domain: string, path: string[]): string[] => {
    if (state.get(domain) === 'open') return [...path, domain];
    if (state.get(domain) === 'done') return [];

    state.set(domain, 'open');
    for (const next of ALLOWED[domain] ?? []) {
      const found = visit(next, [...path, domain]);
      if (found.length) return found;
    }
    state.set(domain, 'done');

    return [];
  };

  for (const domain of Object.keys(ALLOWED)) {
    const found = visit(domain, []);
    if (found.length) return found;
  }

  return [];
}
