import { beforeEach, describe, expect, it, vi } from 'vitest';

const config = { previewPrepareDataAlways: false };
vi.mock('@platform/config/config.js', () => ({ config }));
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
const readSeedCatalog = vi.fn(async () => 'clientes:\n  total: 8');
vi.mock('../seed-catalog.js', () => ({
  parseSeedCatalog: (t: string) => t,
  readSeedCatalog: () => readSeedCatalog(),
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
const pr = { title: 'feat: catálogos', body, base: 'main', headSha: 'head123', branch: 'ronin/1/slice-1' };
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

const seedOnlyBody = [
  '<details><summary>Cómo probar</summary>',
  '',
  '**Datos:**',
  'Los del seed base.',
  '',
  '**Pasos:**',
  '1. Abrir /pedidos.',
  '</details>',
].join('\n');

describe('prepareData when the base seed is enough', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.previewPrepareDataAlways = false;
  });

  it('runs no agent, reads no catalog and says so', async () => {
    // Arrange
    const seedPr = { ...pr, body: seedOnlyBody };

    // Act
    const data = await prepareData({ prNumber: 7, pr: seedPr, session });

    // Assert
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(readSeedCatalog).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(data).toEqual({ preparado: [], noPreparado: [], seedOnly: true });
    expect(writeFile).toHaveBeenCalledWith('/w/state/preview-data.json', expect.stringContaining('seedOnly'));
  });

  it('runs the agent when the requester asked for something', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('{"preparado": ["Un pedido vencido"], "noPreparado": []}');

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: seedOnlyBody }, session, instruction: 'un pedido vencido' });

    // Assert
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({ type: 'prepare-preview-data', catalog: 'clientes:\n  total: 8' });
    expect(data).toEqual({ preparado: ['Un pedido vencido'], noPreparado: [] });
  });

  it('runs the agent anyway when it is set to always', async () => {
    // Arrange
    config.previewPrepareDataAlways = true;
    runAgentTask.mockResolvedValue('{"preparado": [], "noPreparado": []}');

    // Act
    await prepareData({ prNumber: 7, pr: { ...pr, body: seedOnlyBody }, session });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(1);
  });

  it('runs the agent when the PR has no «Cómo probar»', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('{"preparado": [], "noPreparado": []}');

    // Act
    await prepareData({ prNumber: 7, pr: { ...pr, body: 'Arregla el filtro de pedidos.' }, session });

    // Assert
    expect(readSeedCatalog).toHaveBeenCalledTimes(1);
    expect(runAgentTask).toHaveBeenCalledTimes(1);
  });
});
