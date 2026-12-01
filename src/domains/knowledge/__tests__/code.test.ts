import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PreparedTask } from '@platform/agents/agent-task.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { readKnowledge, saveLearned } from '../knowledge.js';
import { runKnowledge, withCodeKnowledge } from '../code.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

// A product repo with two apps and the API outside both, and a PR that
// touches only the backoffice.
function repo(): { path: string; main: string; pr: string } {
  const path = mkdtempSync(join(tmpdir(), 'ronin-code-knowledge-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'ronin@example.com');
  git('config', 'user.name', 'ronin');
  for (const dir of ['apps/backoffice/src', 'apps/webapp/src', 'api/Services']) execFileSync('mkdir', ['-p', join(path, dir)]);
  writeFileSync(join(path, 'ronin.app.json'), JSON.stringify({ apps: { backoffice: { path: 'apps/backoffice' }, webapp: { path: './apps/webapp/' } } }));
  writeFileSync(join(path, 'apps/backoffice/src/Catalogues.tsx'), 'v1');
  writeFileSync(join(path, 'apps/webapp/src/Home.tsx'), 'v1');
  writeFileSync(join(path, 'api/Services/CatalogueService.cs'), 'v1');
  git('add', '.');
  git('commit', '-qm', 'uno');
  const main = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'pr');
  writeFileSync(join(path, 'apps/backoffice/src/Catalogues.tsx'), 'v2');
  git('commit', '-qam', 'pr');
  const pr = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  return { path, main, pr };
}
const on = <T>(path: string, fn: () => Promise<T>, knowledge: { code?: boolean } = { code: true }) =>
  withActiveRepo({ productRepo: `northwind/code-${path.slice(-6)}`, productRepoPath: path, worktreeBaseRef: 'main', knowledge }, fn);

const zone = {
  name: 'Catálogos (API)',
  summary: 'CatalogueService arma los catálogos.',
  files: ['api/Services/CatalogueService.cs'],
  connects: ['GET /api/catalogue'],
};

describe('the bitácora in the runs that change code (#442)', () => {
  it('shows the repo’s and those of the apps the PR touches, and names the rest', async () => {
    const { path, main, pr } = repo();
    await on(path, async () => {
      await saveLearned(null, { used: [], screens: [], zones: [zone], traps: [], removed: [] }, { use: 'code', commit: main });
      const k = runKnowledge();
      expect(await k.show(pr, undefined, [])).toEqual({
        bitacoras: [
          { bitacora: 'repo', indice: 'Zonas del código:\n- Z1 Catálogos (API) — CatalogueService arma los catálogos.' },
          { bitacora: 'backoffice', indice: '(vacía todavía)' },
        ],
        otras: ['webapp'],
      });
      expect(await k.show(pr, 'webapp', [])).toEqual({ bitacora: 'webapp', indice: '(vacía todavía)' });
      await expect(k.show(pr, 'tienda', [])).rejects.toThrow('son "repo", "backoffice", "webapp"');
    });
  });

  it('gives the detail of the entries asked for, each saying whether to check it against where the run started', async () => {
    const { path, main, pr } = repo();
    await on(path, async () => {
      await saveLearned(
        'backoffice',
        { used: [], screens: [], zones: [{ ...zone, name: 'Catálogos', files: ['apps/backoffice/src/Catalogues.tsx'] }], traps: [], removed: [] },
        { use: 'code', commit: main },
      );
      const shown = await runKnowledge().show(pr, 'backoffice', ['Z1', 'T7']);
      expect(shown).toEqual({ entradas: [expect.objectContaining({ id: 'Z1', name: 'Catálogos', verificar: true })], noEstan: ['T7'] });
      expect(await runKnowledge().show(main, 'backoffice', ['Z1'])).toEqual({ entradas: [expect.not.objectContaining({ verificar: true })] });
    });
  });

  it('saves what the run learned on the commit it started from; the repo’s own has no screens', async () => {
    const { path, pr } = repo();
    await on(path, async () => {
      const k = runKnowledge();
      expect(
        await k.learn(pr, 'repo', {
          zonas: [{ nombre: 'Catálogos (API)', resumen: 'CatalogueService.', archivos: ['api/Services/CatalogueService.cs'] }],
          pantallas: [{ ruta: '/catalogos', nombre: 'Catálogos' }],
        }),
      ).toEqual({ guardado: { zonas: 1, pantallas: 0, trampas: 0, usadas: 0, borradas: 0 } });
      expect((await readKnowledge(null)).zones).toEqual([expect.objectContaining({ id: 'Z1', commit: pr })]);
      expect((await readKnowledge(null)).screens).toEqual([]);
      await k.learn(pr, 'backoffice', { pantallas: [{ ruta: '/catalogos', nombre: 'Catálogos', componentes: ['apps/backoffice/src/Catalogues.tsx'] }] });
      expect((await readKnowledge('backoffice')).screens).toEqual([expect.objectContaining({ id: 'S1', route: '/catalogos' })]);
      await expect(k.learn(pr, 'repo', { zonas: [{ nombre: 'Sin archivos' }] })).rejects.toThrow('no hay nada que guardar');
      await expect(k.learn(pr, 'tienda', { usadas: ['Z1'] })).rejects.toThrow('no hay una bitácora "tienda"');
    });
  });

  it('a repo without ronin.app.json has only its own', async () => {
    const path = mkdtempSync(join(tmpdir(), 'ronin-code-knowledge-'));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
    execFileSync('git', ['-c', 'user.email=ronin@example.com', '-c', 'user.name=ronin', 'commit', '-q', '--allow-empty', '-m', 'uno'], { cwd: path });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path, encoding: 'utf8' }).trim();
    await on(path, async () => {
      expect(await runKnowledge().show(head, undefined, [])).toEqual({ bitacoras: [{ bitacora: 'repo', indice: '(vacía todavía)' }], otras: [] });
    });
  });

  it('a run gets its actions and the line that tells it only when the repo turned it on', async () => {
    const { path } = repo();
    const task: PreparedTask = {
      branch: 'b',
      prompt: 'Usa la skill ronin:answer-mentions.',
      checkout: { kind: 'pr-branch' },
      actions: { threads: [], triggers: [], allowed: ['git.push', 'result.report'] },
    };
    await on(path, async () => {
      const withIt = withCodeKnowledge(task);
      expect(withIt.actions?.allowed).toEqual(['git.push', 'result.report', 'knowledge.show', 'knowledge.learn']);
      expect(withIt.knowledge).toBeDefined();
      expect(withIt.prompt).toContain('ronin:code-knowledge');
    });
    await on(
      path,
      async () => {
        expect(withCodeKnowledge(task)).toBe(task);
      },
      {},
    );
  });
});
