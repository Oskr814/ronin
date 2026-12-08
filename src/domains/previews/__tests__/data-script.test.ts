import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/w' }),
}));
const writeFile = vi.fn(async () => {});
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: async (_file: string, args: string[]) => ({ stdout: args[0] === 'merge-base' ? 'base123\n' : '', stderr: '' }),
    fs: { writeFile, mkdir: async () => {}, rm: async () => {}, readFile: async () => '' },
  }),
}));
const exec = vi.fn();
vi.mock('@domains/runtime/services.js', () => ({ appStack: () => ({ exec }) }));
vi.mock('@domains/runtime/app.js', () => ({ checkoutAgent: async () => null }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
vi.mock('../seed-catalog.js', () => ({
  parseSeedCatalog: (t: string) => t,
  readSeedCatalog: async () => 'clientes:\n  total: 8',
  saveSeedCatalog: async () => {},
  seedCatalogPath: async () => '/catalog.yaml',
}));
vi.mock('@domains/knowledge/knowledge.js', () => ({ knowledgeForRun: async () => null, parseLearned: () => null, saveLearned: async () => {} }));
vi.mock('@platform/agents/workshop.js', () => ({ refreshWorkshop: async () => true }));

const { prepareData } = await import('../preview/data.js');

const body = [
  '<details><summary>Cómo probar</summary>',
  '',
  '**Datos:**',
  '- Un cliente con 15 catálogos, 3 vencidos',
  '',
  '**Script de datos:**',
  '',
  '```sql',
  '-- servicio: db',
  '-- comando: psql -v ON_ERROR_STOP=1 -U app -d app',
  'BEGIN;',
  'COMMIT;',
  '```',
  '</details>',
].join('\n');
const pr = { title: 'feat: catálogos', body, baseRefName: 'main', headRefOid: 'head123', headRefName: 'ronin/1/slice-1' };
const session = {
  appName: 'backoffice',
  app: { path: 'apps/backoffice', users: [], steps: [] },
  dir: '/w/workshop-ronin-1-slice-1',
  baseUrl: 'http://127.0.0.1:4000',
  ctx: { ports: {}, port: {} },
  stateDir: '/w/state',
} as never;

describe('prepareData with the PR’s data script (#898, part 5b)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs the script as is, without an agent, and tells its «Datos»', async () => {
    // Arrange
    exec.mockResolvedValue({ exitCode: 0, output: 'BEGIN\nCOMMIT\n' });

    // Act
    const data = await prepareData({ prNumber: 7, pr, session });

    // Assert
    expect(exec).toHaveBeenCalledWith('db', 'psql -v ON_ERROR_STOP=1 -U app -d app', false, expect.stringContaining('BEGIN;'));
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(data).toEqual({ preparado: ['Un cliente con 15 catálogos, 3 vencidos'], noPreparado: [] });
  });

  it('hands the agent what the script printed when it failed', async () => {
    // Arrange
    exec.mockResolvedValue({ exitCode: 3, output: 'ERROR:  column "due" does not exist\n' });
    runAgentTask.mockResolvedValue('{"preparado": ["Un cliente con 15 catálogos"], "noPreparado": []}');

    // Act
    const data = await prepareData({ prNumber: 7, pr, session });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({ type: 'prepare-preview-data', scriptFailure: 'ERROR:  column "due" does not exist\n' });
    expect(data).toEqual({ preparado: ['Un cliente con 15 catálogos'], noPreparado: [] });
  });

  it('leaves the script to the agent when the requester asked for more', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('{"preparado": [], "noPreparado": []}');

    // Act
    await prepareData({ prNumber: 7, pr, session, instruction: 'que haya 40 catálogos' });

    // Assert
    expect(exec).not.toHaveBeenCalled();
    expect(runAgentTask.mock.calls[0][0]).not.toHaveProperty('scriptFailure');
  });
});
