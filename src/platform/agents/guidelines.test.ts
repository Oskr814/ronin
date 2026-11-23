import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findGuidelines, guidelinesRule, guidelinesUse, sortGuidelines } from './guidelines.js';
import { globRegex, parseZones, readZones, zonesTouched } from './zones.js';

describe('guidelines', () => {
  it('lists the root first, then by depth, and skips what a build or a dependency brings', () => {
    const paths = ['apps/web/AGENTS.md', 'DESIGN.md', 'node_modules/x/AGENTS.md', 'apps/web/src/README.md', 'AGENTS.md', 'apps/api/x/ARCHITECTURE.md'];

    const sorted = sortGuidelines(paths);

    expect(sorted).toEqual(['AGENTS.md', 'DESIGN.md', 'apps/web/AGENTS.md', 'apps/api/x/ARCHITECTURE.md']);
  });

  it('puts the app’s own before the rest of the repo’s', () => {
    const paths = ['DESIGN.md', 'apps/api/AGENTS.md', 'apps/web/AGENTS.md'];

    const rule = guidelinesRule(paths, 'follow', { appPath: 'apps/web' });

    expect(rule.split('\n').slice(1)).toEqual(['- `DESIGN.md`', '- `apps/web/AGENTS.md`', '- `apps/api/AGENTS.md`']);
    expect(rule).toContain('(`apps/web`)');
  });

  it('has a review read them from the base, and nothing to say without any', () => {
    const review = guidelinesRule(['DESIGN.md'], 'review', { baseRef: 'origin/main' });

    expect(review).toContain('git show origin/main:<ruta>');
    expect(review).toContain('es un hallazgo');
    expect(guidelinesRule([], 'follow')).toBe('');
  });

  it('is for the runs that propose, change or review code, not for the rest', () => {
    expect(guidelinesUse('portal-request')).toBe('follow');
    expect(guidelinesUse('implement-slice')).toBe('follow');
    expect(guidelinesUse('internal-review')).toBe('review');
    expect(guidelinesUse('write-update')).toBeNull();
    expect(guidelinesUse('portal-interview')).toBeNull();
  });
});

describe('zones', () => {
  const markdown = [
    '# API',
    '',
    '## Zonas',
    '',
    '### Del equipo',
    '- `Auth/**`: inicio de sesión y tokens',
    '- `/deploy/**` — el despliegue, desde la raíz',
    '',
    '### De cuidado',
    '- `**/Migrations/**`: el esquema',
    '',
    '### Algo que no es un nivel',
    '- `ignorado/**`',
    '',
    '## Otra sección',
    '- `fuera/**`: no cuenta',
  ].join('\n');

  it('reads each level’s globs, relative to the folder of its file', () => {
    const zones = parseZones(markdown, 'apps/api/ARCHITECTURE.md');

    expect(zones.map((z) => [z.level, z.glob, z.what])).toEqual([
      ['team', 'apps/api/Auth/**', 'inicio de sesión y tokens'],
      ['team', 'deploy/**', 'el despliegue, desde la raíz'],
      ['careful', 'apps/api/**/Migrations/**', 'el esquema'],
    ]);
  });

  it('reads the headings in English too', () => {
    const zones = parseZones('## Zones\n### Shared\n- `packages/ui/**`: shared components\n');

    expect(zones).toEqual([{ level: 'shared', glob: 'packages/ui/**', what: 'shared components', source: 'ARCHITECTURE.md' }]);
  });

  it('matches `*` inside a folder and `**` across folders', () => {
    expect(globRegex('apps/*/Program.cs').test('apps/api/Program.cs')).toBe(true);
    expect(globRegex('apps/*/Program.cs').test('apps/api/x/Program.cs')).toBe(false);
    expect(globRegex('**/Migrations/**').test('Migrations/0001.cs')).toBe(true);
    expect(globRegex('**/Migrations/**').test('apps/api/Migrations/0001.cs')).toBe(true);
    expect(globRegex('src/a.ts').test('src/aXts')).toBe(false);
  });

  it('says which zones a change touches, with the file that touched each', () => {
    const zones = parseZones(markdown, 'apps/api/ARCHITECTURE.md');

    const hits = zonesTouched(['apps/web/page.tsx', 'apps/api/Migrations/0042.cs'], zones);

    expect(hits.map((h) => [h.zone.level, h.path])).toEqual([['careful', 'apps/api/Migrations/0042.cs']]);
  });
});

describe('in a checkout', () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ronin-guidelines-'));
    git('init', '-q');
    await mkdir(join(dir, 'apps/api'), { recursive: true });
    await writeFile(join(dir, 'AGENTS.md'), '# repo\n');
    await writeFile(join(dir, 'apps/api/ARCHITECTURE.md'), '## Zonas\n### Del equipo\n- `Auth/**`: tokens\n');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
    await writeFile(join(dir, 'DESIGN.md'), '# sin commit\n');
  });

  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it('lists what git has at the ref, not what is lying in the folder', async () => {
    const found = await findGuidelines(dir);

    expect(found).toEqual(['AGENTS.md', 'apps/api/ARCHITECTURE.md']);
  });

  it('reads the zones of every ARCHITECTURE.md', async () => {
    const zones = await readZones(dir);

    expect(zones.map((z) => z.glob)).toEqual(['apps/api/Auth/**']);
  });

  it('finds none in a folder that isn’t a checkout', async () => {
    const found = await findGuidelines(tmpdir() + '/no-existe-ronin');

    expect(found).toEqual([]);
  });
});
