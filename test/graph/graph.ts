import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

// The domain map of #825: where each file of src/domains/ goes, and which
// domains each one may import once it's there. The test fails on any import
// outside that map.

export const SRC = resolve(import.meta.dirname, '..', '..', 'src');
const DOMAINS = join(SRC, 'domains');

// What each domain may import, besides platform/ and ui/. No cycles.
export const ALLOWED: Record<string, string[]> = {
  model: [],
  access: [],
  // review: Cambiar commits and records its changes as the PR's companion does (#1079).
  // previews: it changes the data of the item's preview (app.exec).
  // runtime: it starts the repo's services for its tests (#1190).
  chat: ['model', 'runtime', 'review', 'previews'],
  runtime: [],
  knowledge: ['runtime'],
  workspaces: ['model', 'access', 'runtime'],
  explorations: ['access', 'model', 'runtime', 'knowledge'],
  previews: ['access', 'model', 'runtime', 'knowledge', 'review'],
  review: ['access', 'model', 'runtime', 'knowledge'],
  develop: ['access', 'model', 'workspaces', 'runtime', 'knowledge', 'review'],
  // chat: its session asks for Aprobar el spec and Detener as the chat's does (#1086).
  spec: ['access', 'model', 'workspaces', 'runtime', 'knowledge', 'chat'],
  deploys: ['access', 'model', 'workspaces', 'runtime'],
  meetings: ['access', 'model', 'workspaces'],
  ordering: ['model'],
  // chat: the person's answer to the team, in the team's chat about the request (#1467).
  portal: ['access', 'model', 'workspaces', 'runtime', 'knowledge', 'develop', 'spec', 'deploys', 'chat'],
  // review: what people found that ronin's review missed (#1341).
  metrics: ['access', 'model', 'workspaces', 'develop', 'review'],
  runners: ['access', 'workspaces'],
  report: [],
};

// Where something goes that isn't a domain: the tablero's backend or platform/.
export const APPS = 'apps';
export const PLATFORM = 'platform';

// Where each folder or file of src/domains/ goes (the table «De dónde a
// dónde» of the analysis). The longest path that matches wins.
export const DESTINATION: Record<string, string> = {
  access: 'access',
  chat: 'chat',
  deploys: 'deploys',
  develop: 'develop',
  explorations: 'explorations',
  knowledge: 'knowledge',
  meetings: 'meetings',
  metrics: 'metrics',
  model: 'model',
  ordering: 'ordering',
  portal: 'portal',
  previews: 'previews',
  report: 'report',
  review: 'review',
  runners: 'runners',
  runtime: 'runtime',
  spec: 'spec',
  workspaces: 'workspaces',
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'vendor' ? [] : files(path);

    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

// Where a file of src/ goes: a domain, APPS or PLATFORM. Undefined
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
// relative to src/. Tests included: they move with their domain. What
// apps/ imports doesn't count.
export function outside(): string[] {
  const found = new Set<string>();
  for (const file of files(DOMAINS)) {
    const from = destination(file);
    if (from === undefined || from === APPS) continue;

    for (const target of imported(file)) {
      const to = destination(target);
      if (to === undefined || to === from || to === PLATFORM || relative(SRC, target).startsWith('ui/')) continue;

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
