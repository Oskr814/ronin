import { describe, it, expect, vi } from 'vitest';

vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main', githubLogin: 'ronin-agent', githubWebUrl: 'https://github.com' } }));
const REPO_ENTRY = vi.hoisted(() => ({ productRepo: 'northwind/shoppingcart', worktreeBaseRef: 'origin/develop' }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => REPO_ENTRY, currentRepo: () => REPO_ENTRY }));
const listIssuesWithLabel = vi.hoisted(() => vi.fn());
const createIssue = vi.hoisted(() => vi.fn());
// The labels, read once with the GitHub connection (legacy-labels.ts).
vi.mock('@platform/integrations/github/legacy-labels.js', () => ({
  githubClientOf: () => ({}),
  issuesWithLabel: (_client: unknown, _repo: string, label: string) => listIssuesWithLabel(label),
}));
// The finding's issue, opened through the issues integration (tracker.ts).
vi.mock('@platform/integrations/registry/numbered-issues.js', () => {
  const ref = (n: number) => ({ connectionId: 'github', kind: 'work', id: `northwind/shoppingcart#${n}` });
  const createAs = async (work: { title: string; body: string }) => {
    const made = (await createIssue(work.title, work.body)) as { number: number; url: string };
    return { key: `northwind/shoppingcart#${made.number}`, ref: ref(made.number), url: made.url };
  };
  const actor = { profile: 'service_account', distinctActor: true, identity: null };
  return { numberedIssues: async () => ({ project: { repo: 'northwind/shoppingcart' }, ref, issues: { actor, createAs } }) };
});
// The PRs are the fake code integration's (#970).
const code = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => code.repo }));
vi.mock('@platform/config/reach.js', () => ({ install: () => ({ ownAccount: false }) }));
vi.mock('@platform/linear/linear-assign.js', () => ({ queueExplorationProject: vi.fn() }));
const delegateRepoIssue = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock('@domains/model/tracker-work.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  otherTracker: async () => null,
  delegateRepoIssue: (...args: unknown[]) => delegateRepoIssue(...args),
}));

import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  batchOfBranch,
  currentBatch,
  explorationBranch,
  findingIssueKey,
  findingsAddedOverBase,
  openFindingIssues,
  renderDigest,
  renderFindingIssue,
} from '../pr.js';
import { findingFileName, parseFinding, serializeFinding } from '../memory.js';
import { findingWorkKey, fingerprintOf } from '../finding-issues.js';
import type { Finding, FindingMeta } from '../types.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { fakeRepoCode } from './fake-code.js';

// The quotas, the locks and the runs are in the database (#831), and the
// issue of each finding (#970).
const db = useTestDb(['quotas', 'repo_state', 'locks', 'lock_waits', 'runs', 'finding_issues']);

function meta(overrides: Partial<FindingMeta> = {}): FindingMeta {
  return {
    id: 'F-0007',
    tipo: 'hallazgo',
    titulo: 'Doble toque duplica el pedido',
    funcion: 'pedidos.confirmar',
    senal: 'bug',
    gravedad: 'bug',
    charter: 'interrupciones',
    viewport: 'mobile',
    rol: 'Sales',
    semilla: 83121,
    fecha: '2026-10-14',
    estado: 'propuesto',
    huella: 'pedidos.confirmar|doble-toque|duplicado',
    ...overrides,
  };
}

describe('batches', () => {
  it('names the branch after the batch and reads it back, old weekly ones included', () => {
    expect(explorationBranch('2026-10-12')).toBe('ronin/exploration/2026-10-12');
    expect(batchOfBranch('ronin/exploration/2026-10-12-2')).toBe('2026-10-12-2');
    expect(batchOfBranch('ronin/exploration/2026-W42')).toBe('2026-W42');
    expect(batchOfBranch('ronin/42/slice-1')).toBeUndefined();
  });
});

describe('currentBatch', () => {
  it('goes to the open exploration PR, the oldest if there are more', async () => {
    const repo = fakeRepoCode('northwind/shoppingcart');
    code.repo = repo;
    repo.code.world.push(repo.project, 'develop', { 'README.md': 'hola' });
    for (const branch of ['ronin/exploration/2026-W42', 'ronin/exploration/2026-10-14', 'ronin/42/slice-1']) {
      repo.code.world.push(repo.project, branch, { [`${branch}.md`]: 'x' }, { from: 'develop' });
      await repo.code.openChange({ project: repo.project, branch, base: 'develop', title: branch, body: '' });
    }

    const batch = await currentBatch('2026-10-15');

    expect(batch).toEqual({ batch: '2026-W42', prNumber: 1 });
  });
});

describe('renderFindingIssue', () => {
  it('carries the finding with its images, where it came from and a searchable key', () => {
    const finding: Finding = {
      ...meta(),
      body: '## Doble toque duplica el pedido\n\n### Cómo reproducirlo\n\n1. Tocar dos veces\n\n<img src="https://github.com/o/r/blob/abc/a.png?raw=true" alt="dos filas" width="320">',
    };
    const { title, body } = renderFindingIssue('backoffice', finding, 'https://github.com/o/r/blob/b/f.md');
    expect(title).toBe('Doble toque duplica el pedido');
    expect(body.startsWith('### Cómo reproducirlo')).toBe(true);
    expect(body).toContain('<img src="https://github.com/o/r/blob/abc/a.png?raw=true"');
    expect(body).toContain('semilla 83121');
    expect(body).toContain(findingIssueKey('backoffice', 'F-0007'));
    expect(findingIssueKey('backoffice', 'F-0007')).toBe('ronin-ficha:backoffice/F-0007');
    expect(body).toContain('Ya está asignado a ronin');
    expect(body).not.toContain('Viene de');
  });

  it('links the issue whose request the finding came from, and the finding keeps it', () => {
    const finding: Finding = { ...meta({ origen: 31 }), body: '## x\n\ny' };
    expect(renderFindingIssue('backoffice', finding, 'u').body).toContain('Viene de lo que se pidió en #31.');
    expect(parseFinding(serializeFinding(finding)).origen).toBe(31);
  });
});

describe('openFindingIssues', () => {
  async function approvedFinding(id = 'F-0007', overrides: Partial<FindingMeta> = {}): Promise<{ dir: string; path: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'ronin-findings-'));
    await mkdir(join(dir, 'findings'));
    const finding: Finding = { ...meta({ id, estado: 'aprobado', ...overrides }), body: '## Doble toque duplica el pedido\n\nPasa al tocar dos veces.' };
    const path = join(dir, 'findings', findingFileName(finding));
    await writeFile(path, serializeFinding(finding));

    return { dir, path };
  }

  it("opens an approved finding's issue assigned to ronin, without labels, and writes its number into the finding and the model", async () => {
    // Arrange
    const { dir, path } = await approvedFinding();
    listIssuesWithLabel.mockReset().mockResolvedValue([]);
    createIssue.mockReset().mockResolvedValue({ number: 950, url: 'u' });

    // Act
    const opened = await openFindingIssues('backoffice', dir, dir, 'main', (f) => f.estado === 'aprobado');

    // Assert
    expect(opened).toEqual([{ id: 'F-0007', issue: 950 }]);
    expect(createIssue.mock.calls[0]).toEqual(['Doble toque duplica el pedido', expect.stringContaining('ronin-ficha:backoffice/F-0007')]);
    expect(delegateRepoIssue).toHaveBeenCalledWith('northwind/shoppingcart', 950, expect.objectContaining({ origin: 'exploration' }));
    expect(parseFinding(await readFile(path, 'utf8')).issue).toBe(950);
    expect(await db().selectFrom('finding_issues').select(['finding', 'issue', 'fingerprint']).execute()).toEqual([
      { finding: 'backoffice/F-0007', issue: '950', fingerprint: 'pedidos-confirmar|doble-toque|duplicado' },
    ]);
  });

  it('a retry of the same finding finds the issue it opened, and opens no second one', async () => {
    // Arrange
    const first = await approvedFinding('F-0007');
    const retry = await approvedFinding('F-0007', { huella: 'Pedidos.confirmar | Doble toque | Duplicado' });
    listIssuesWithLabel.mockReset().mockResolvedValue([]);
    createIssue.mockReset().mockResolvedValue({ number: 950, url: 'u' });
    await openFindingIssues('backoffice', first.dir, first.dir, 'main', () => true);

    // Act
    const again = await openFindingIssues('backoffice', retry.dir, retry.dir, 'main', () => true);

    // Assert
    expect(again).toEqual([{ id: 'F-0007', issue: 950 }]);
    expect(createIssue).toHaveBeenCalledTimes(1);
  });

  it('a new finding with the id of one from an exploration PR closed without merging opens its own issue, and keeps it (#970)', async () => {
    // Arrange
    const old = await approvedFinding('F-0002');
    const fresh = await approvedFinding('F-0002', { titulo: 'El filtro por fecha no filtra', huella: 'pedidos.filtrar|fecha-ignorada|lista-completa' });
    listIssuesWithLabel.mockReset().mockResolvedValue([]);
    createIssue.mockReset().mockResolvedValueOnce({ number: 960, url: 'u' }).mockResolvedValueOnce({ number: 961, url: 'u' });
    await openFindingIssues('backoffice', old.dir, old.dir, 'main', () => true);

    // Act
    const opened = await openFindingIssues('backoffice', fresh.dir, fresh.dir, 'main', () => true);

    // Assert
    expect(opened).toEqual([{ id: 'F-0002', issue: 961 }]);
    expect(createIssue.mock.calls[1][0]).toBe('El filtro por fecha no filtra');
    expect(parseFinding(await readFile(fresh.path, 'utf8')).issue).toBe(961);
    expect(await db().selectFrom('finding_issues').select(['finding', 'issue', 'fingerprint']).execute()).toEqual([
      { finding: 'backoffice/F-0002', issue: '961', fingerprint: 'pedidos-filtrar|fecha-ignorada|lista-completa' },
    ]);
  });

  it('finds the issue a finding already has, from the ronin:propuesta label once and then from the model (#970)', async () => {
    // Arrange
    const first = await approvedFinding('F-0007');
    const second = await approvedFinding('F-0008');
    listIssuesWithLabel.mockReset().mockResolvedValue([{ number: 77, body: 'Algo\n\n`ronin-ficha:backoffice/F-0007`', state: 'OPEN' }]);
    createIssue.mockReset().mockResolvedValue({ number: 951, url: 'u' });

    // Act
    const fromLabel = await openFindingIssues('backoffice', first.dir, first.dir, 'main', () => true);
    const opened = await openFindingIssues('backoffice', second.dir, second.dir, 'main', () => true);

    // Assert
    expect(fromLabel).toEqual([{ id: 'F-0007', issue: 77 }]);
    expect(opened).toEqual([{ id: 'F-0008', issue: 951 }]);
    expect(createIssue).toHaveBeenCalledTimes(1);
    expect(listIssuesWithLabel).toHaveBeenCalledTimes(1);
    expect(listIssuesWithLabel).toHaveBeenCalledWith('ronin:propuesta');
  });
});

describe('findingWorkKey', () => {
  it("keys a finding's work in another tracker by its id and its huella, so a new finding with an old id gets its own", () => {
    // Arrange
    const key = findingIssueKey('backoffice', 'F-0002');

    // Act
    const same = [
      findingWorkKey(key, fingerprintOf('pedidos.confirmar|doble-toque|duplicado')),
      findingWorkKey(key, fingerprintOf('Pedidos.confirmar | Doble toque | Duplicado')),
    ];
    const other = findingWorkKey(key, fingerprintOf('pedidos.filtrar|fecha-ignorada|lista-completa'));

    // Assert
    expect(same[0]).toMatch(/^ronin-ficha:backoffice\/F-0002:[0-9a-f]{8}$/);
    expect(same[1]).toBe(same[0]);
    expect(other).not.toBe(same[0]);
  });
});

describe('renderDigest', () => {
  it('lists the findings this PR adds per app with their state, and how to review', () => {
    const memory = {
      dir: '/m',
      inventory: { funciones: [] },
      knowledge: '',
      findings: [
        meta(),
        meta({ id: 'F-0008', titulo: 'Idea: escanear | código', tipo: 'idea', gravedad: 'pulido', estado: 'rechazado', motivo: 'no hay lectores' }),
        meta({ id: 'F-0009', titulo: 'Con issue', issue: 812 }),
        meta({ id: 'F-0010', titulo: 'Seed roto', entorno: true }),
        meta({ id: 'F-0001', titulo: 'De un PR anterior', fecha: '2026-10-01' }),
      ],
    };
    const digest = renderDigest({
      since: '2026-10-12',
      branch: 'ronin/exploration/2026-10-12',
      repo: 'o/r',
      apps: [{ appName: 'backoffice', memory, findingIds: new Set(['F-0007', 'F-0008', 'F-0009', 'F-0010']), runs: ['2026-10-14-123'] }],
    });
    expect(digest).toContain('# Exploración de ronin — desde 2026-10-12');
    expect(digest).toContain('comenta en su ficha');
    expect(digest).toContain('rehago la captura del después');
    expect(digest).toContain(
      '[F-0007](https://github.com/o/r/blob/ronin/exploration/2026-10-12/docs/exploration/backoffice/findings/F-0007-doble-toque-duplica-el-pedido.md)',
    );
    expect(digest).toContain('Idea: escanear / código');
    expect(digest).toContain('rechazada: no hay lectores');
    expect(digest).toContain('issue #812');
    expect(digest).toContain('Seed roto _(entorno de dev)_');
    expect(digest).not.toContain('De un PR anterior');
    expect(digest).toContain('runs/2026-10-14-123.md');
  });

  it('says so when an app has nothing in this PR', () => {
    const digest = renderDigest({
      since: '2026-10-12',
      branch: 'b',
      repo: 'o/r',
      apps: [{ appName: 'backoffice', memory: { dir: '', inventory: { funciones: [] }, knowledge: '', findings: [] }, findingIds: new Set(), runs: [] }],
    });
    expect(digest).toContain('Sin propuestas en este pull request.');
  });
});

describe('findingsAddedOverBase', () => {
  const dir = 'docs/exploration/backoffice';
  it('leaves out findings an earlier, merged PR already brought, even when this branch updates them (northwind/shoppingcart#810)', () => {
    const changed = [
      `${dir}/findings/F-0001-agregar-un-producto.md`,
      `${dir}/findings/F-0005-reconteo.md`,
      `${dir}/findings/F-0006-ultimo-grupo.md`,
      `${dir}/inventory.yml`,
      `${dir}/runs/2026-10-13-691034.md`,
    ];
    const base = [`${dir}/findings/F-0001-agregar-un-producto.md`, `${dir}/findings/F-0005-reconteo.md`];
    expect(findingsAddedOverBase(changed, base)).toEqual(new Set(['F-0006']));
  });

  it('matches by id, so an old finding whose file was renamed is still old', () => {
    expect(findingsAddedOverBase([`${dir}/findings/F-0002-titulo-nuevo.md`], [`${dir}/findings/F-0002-titulo-viejo.md`])).toEqual(new Set());
  });
});
