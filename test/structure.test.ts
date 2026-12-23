import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The layers of src/ (docs/ARCHITECTURE.md, «Estructura del código»): the
// dependencies go one way, apps → domains → platform. Checked on every
// relative import, tests included, so a shortcut back fails here instead of
// growing quietly.

const SRC = resolve(import.meta.dirname, '..', 'src');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'vendor' ? [] : files(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

// Each file's imports into src/, relative or by alias (@platform/…, #310), as
// the layer they land in (apps/<app> for an app), and whether they bring
// only types.
function imports(file: string): Array<{ spec: string; to: string; typeOnly: boolean }> {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(import type [^;]*?from|from|import\(|vi\.mock\()\s*'((?:\.{1,2}|@(?:apps|domains|platform|ui))\/[^']+)'/g)].map(
    ([, how, spec]) => {
      const path = spec.startsWith('@') ? join(SRC, spec.slice(1)) : resolve(dirname(file), spec);
      const to = relative(SRC, path).split('/');
      return { spec, to: to[0] === 'apps' ? `apps/${to[1]}` : to[0], typeOnly: how.startsWith('import type') };
    },
  );
}

const crossings = (from: string, forbidden: string[], typesAllowed = false) =>
  files(join(SRC, from)).flatMap((file) =>
    imports(file)
      .filter((i) => forbidden.some((f) => i.to === f || i.to.startsWith(`${f}/`)) && !(typesAllowed && i.typeOnly))
      .map((i) => `${relative(SRC, file)} → ${i.spec}`),
  );

describe('the layers of src/', () => {
  it('platform/ imports no domain and no app', () => {
    expect(crossings('platform', ['domains', 'apps'])).toEqual([]);
  });

  it('domains/ import no app', () => {
    expect(crossings('domains', ['apps'])).toEqual([]);
  });

  // What runs on the code (git, docker, the dev servers) goes through
  // platform/host (#235, stage 4): only ronin's own processes start there
  // directly — `claude -p`, `codex` (#921) and its workers. GitHub goes by
  // its API, through the integration (#970). The GitHub simulator (#1018)
  // is GitHub, not ronin: it keeps its bare repos and serves them with its
  // own git. The scripted claude of the demo (#1018) is a stand-in for the
  // `claude` command, not ronin: it runs git and ronin-act as an agent does.
  it("only platform/host and ronin's own launchers start processes", () => {
    const allowed = [
      'platform/host/as-user.ts',
      'platform/host/host.ts',
      'platform/integrations/claude/process.ts',
      'platform/integrations/claude/simulator/scripted/commands.ts',
      'platform/integrations/codex/process.ts',
      'platform/integrations/github/simulator/git.ts',
      'platform/integrations/github/simulator/git-http.ts',
      'platform/workers/worker-launch.ts',
    ];
    const starting = files(SRC)
      .filter((file) => !/\.test\.tsx?$/.test(file) && /from 'node:child_process'/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file))
      .filter((file) => !allowed.includes(file));
    expect(starting).toEqual([]);
  });

  // The web apps run in the browser: from the server they take only the
  // types of its routes, and share their React pieces through ui/.
  it('ui/ imports nothing of the server', () => {
    expect(crossings('ui', ['apps', 'domains', 'platform'], true)).toEqual([]);
  });

  it('the web apps take only types from the server', () => {
    for (const app of ['dashboard', 'portal', 'live']) expect(crossings(`apps/${app}/src`, ['domains', 'platform', 'apps/api'], true)).toEqual([]);
  });

  // Relative only nearby: './x.js', or one '../' without leaving the root of
  // src/. Anything farther goes by its alias (#310).
  it('imports that go far use the alias', () => {
    const far = files(SRC).flatMap((file) => {
      const root = relative(SRC, file).split('/')[0];
      return imports(file)
        .filter((i) => i.spec.startsWith('../../') || (i.spec.startsWith('../') && !(i.to === root || i.to.startsWith(`${root}/`))))
        .map((i) => `${relative(SRC, file)} → ${i.spec}`);
    });
    expect(far).toEqual([]);
  });

  // A domain's tests go in a __tests__ folder next to the code they test
  // (#824), so a folder shows only the code.
  it("domains' tests go in __tests__", () => {
    const loose = files(join(SRC, 'domains'))
      .filter((file) => /\.test\.tsx?$/.test(file) && !file.split('/').includes('__tests__'))
      .map((file) => relative(SRC, file));

    expect(loose).toEqual([]);
  });

  // A domain's types.ts (#824) has only types: no values, and imports of
  // types alone, so importing it never loads code.
  it("a domain's types.ts has only types", () => {
    const valued = readdirSync(join(SRC, 'domains'))
      .map((domain) => join(SRC, 'domains', domain, 'types.ts'))
      .filter((file) => existsSync(file))
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => /^(import (?!type )|export (?!(type|interface) )|(const|let|function|class|enum) )/.test(line))
          .map((line) => `${relative(SRC, file)}: ${line}`),
      );

    expect(valued).toEqual([]);
  });
});

// A domain's index.ts is its contract (#824): the names the other domains and
// the apps may take from it, each from its file. They import the file, never
// the index, so a domain doesn't load the whole of another one.
describe('the contract of each domain', () => {
  const DOMAINS = join(SRC, 'domains');
  const domainOf = (file: string) => relative(DOMAINS, file).match(/^([^./][^/]*)\//)?.[1] ?? null;
  const isTest = (file: string) => /(^|\/)__tests__\/|\.test\.tsx?$/.test(file);
  const toTs = (path: string) => [path.replace(/\.js$/, '.ts'), path.replace(/\.js$/, '.tsx')].find((p) => existsSync(p)) ?? path;
  const target = (file: string, spec: string) => toTs(spec.startsWith('@') ? join(SRC, spec.slice(1)) : resolve(dirname(file), spec));
  const NAMED = /(import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'((?:\.{1,2}|@(?:apps|domains|platform|ui))\/[^']+)'/g;
  const names = (list: string) =>
    list
      .split(',')
      .map(
        (e) =>
          e
            .trim()
            .replace(/^type\s+/, '')
            .split(/\s+as\s+/)[0],
      )
      .filter(Boolean);

  // domain → "file#name" it exposes.
  const contract = new Map<string, Set<string>>();
  for (const domain of readdirSync(DOMAINS)) {
    const index = join(DOMAINS, domain, 'index.ts');
    const exposed = new Set<string>();
    if (existsSync(index))
      for (const [, , list, spec] of readFileSync(index, 'utf8').matchAll(NAMED)) for (const n of names(list)) exposed.add(`${target(index, spec)}#${n}`);
    contract.set(domain, exposed);
  }

  const outside = files(SRC).flatMap((file) =>
    isTest(file)
      ? []
      : [...readFileSync(file, 'utf8').matchAll(NAMED)].flatMap(([, , list, spec]) => {
          const to = target(file, spec);
          const domain = domainOf(to);

          return domain && domain !== domainOf(file) ? names(list).map((n) => ({ file, domain, to, n })) : [];
        }),
  );

  it('takes from another domain only what its index.ts lists', () => {
    const unlisted = outside
      .filter(({ domain, to, n }) => !contract.get(domain)?.has(`${to}#${n}`))
      .map(({ file, to, n }) => `${relative(SRC, file)} → ${n} (${relative(SRC, to)})`);

    expect(unlisted).toEqual([]);
  });

  it('imports the file, never the index', () => {
    const throughIndex = files(SRC)
      .flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/(?:from|import\(|vi\.mock\()\s*'([^']+)'/g)].map(([, spec]) => ({ file, spec })))
      .filter(({ file, spec }) => /^(\.|@domains\/)/.test(spec) && /^[^/]+\/index\.ts$/.test(relative(DOMAINS, target(file, spec))))
      .map(({ file, spec }) => `${relative(SRC, file)} → ${spec}`);

    expect(throughIndex).toEqual([]);
  });

  it('lists nothing nobody takes', () => {
    const taken = new Set(outside.map(({ to, n }) => `${to}#${n}`));
    const unused = [...contract].flatMap(([, exposed]) => [...exposed].filter((key) => !taken.has(key)).map((key) => relative(SRC, key)));

    expect(unused).toEqual([]);
  });
});
