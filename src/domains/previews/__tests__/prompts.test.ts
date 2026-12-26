import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

// What the agent does is in its skill (#257); the prompt carries the run.
const skill = readFileSync('plugin/skills/prepare-data/SKILL.md', 'utf8');

vi.mock('@platform/config/config.js', () => ({
  config: {
    worktreeBaseRef: 'origin/main',
    externalReviewWorkerModel: 'sonnet',
    githubLogin: 'ronin-agent',
  },
  agentModelFor: (taskType: string) => `model-for-${taskType}`,
  agentEffortFor: (taskType: string) => `effort-for-${taskType}`,
  reviewWorkerModel: () => 'sonnet',
}));

const activeRepo = vi.fn();
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: (...args: unknown[]) => activeRepo(...args),
}));

const ensureWorktree = vi.fn();
const remoteBranchExists = vi.fn();
const ensureExternalReviewWorktree = vi.fn();
const removeExternalReviewWorktree = vi.fn();
const ensureTrustedFixWorktree = vi.fn();
const removeTrustedFixWorktree = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({
  ensureWorktree: (...args: unknown[]) => ensureWorktree(...args),
  remoteBranchExists: (...args: unknown[]) => remoteBranchExists(...args),
  ensureExternalReviewWorktree: (...args: unknown[]) => ensureExternalReviewWorktree(...args),
  removeExternalReviewWorktree: (...args: unknown[]) => removeExternalReviewWorktree(...args),
  ensureTrustedFixWorktree: (...args: unknown[]) => ensureTrustedFixWorktree(...args),
  removeTrustedFixWorktree: (...args: unknown[]) => removeTrustedFixWorktree(...args),
}));

const runAgent = vi.fn();
vi.mock('@platform/agents/repo-agent.js', async (importOriginal) => {
  const { agentOf } = await import('@platform/agents/testing.js');
  return {
    ...(await importOriginal<typeof import('@platform/agents/repo-agent.js')>()),
    repoAgent: () => agentOf((task, workspace) => runAgent(task, workspace)),
  };
});

const rm = vi.fn();
const writeFile = vi.fn();
vi.mock('node:fs/promises', () => ({
  rm: (...args: unknown[]) => rm(...args),
  writeFile: (...args: unknown[]) => writeFile(...args),
}));

const { previewTask } = await import('../prompts.js');
// What a test reads is the prompt each task builds, with its checkout
// mocked.
const buildTask = (task: Parameters<typeof previewTask>[0]) => previewTask(task).prepare();

beforeEach(() => {
  vi.clearAllMocks();
  activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' });
  ensureWorktree.mockResolvedValue('/tmp/worktree');
  ensureExternalReviewWorktree.mockResolvedValue('/tmp/worktree');
  removeExternalReviewWorktree.mockResolvedValue(undefined);
  ensureTrustedFixWorktree.mockResolvedValue('/tmp/worktree');
  removeTrustedFixWorktree.mockResolvedValue(undefined);
  runAgent.mockResolvedValue(undefined);
  rm.mockResolvedValue(undefined);
  writeFile.mockResolvedValue(undefined);
});

describe('runAgentTask — prepare-preview-data', () => {
  const task = {
    type: 'prepare-preview-data' as const,
    prNumber: 818,
    appName: 'backoffice',
    appPath: 'apps/backoffice',
    checkoutDir: '/tmp/worktrees/preview-pr-818',
    outputDir: '/tmp/worktrees/preview-pr-818/.ronin-app',
    title: 'fix: mostrar todos los catálogos',
    body: '## Cómo se verificó\nTests.\n\n<details><summary>Cómo probar</summary>\n\n**Datos:**\n- un cliente con más de 12 catálogos\n\n**Pasos:**\n1. Como Admin, en /clientes, abrir el cliente: se ven todos\n</details>',
    instruction: 'que algunos estén vencidos',
    diff: { mergeBase: 'abc123', stat: ' 4 files changed' },
    baseUrl: 'http://127.0.0.1:5173',
    services: '- web:80 → http://127.0.0.1:41234',
    app: { exec: vi.fn() },
    users: [{ role: 'Admin', username: 'admin@x.com', password: 'password' }],
  };

  it('runs in the preview checkout, sealed, reaching the stack only through app.exec', async () => {
    const prepared = await buildTask(task);

    expect(prepared.checkout).toEqual({ kind: 'dir', dir: '/tmp/worktrees/preview-pr-818' });
    expect(prepared.sealed).toEqual({ outputDir: '/tmp/worktrees/preview-pr-818/.ronin-app' });
    expect(prepared.actions?.allowed).toEqual(['app.exec']);
    expect(prepared.app).toBe(task.app);
  });

  it('gives the PR, the request and the running stack, fencing what people wrote', async () => {
    const { prompt } = await buildTask(task);
    expect(prompt).toMatch(/^Usa la skill ronin:prepare-data, para preparar los datos\./);
    expect(prompt).toContain('<<<PR_START>>>\n# fix: mostrar todos los catálogos\n\n## Cómo se verificó');
    expect(prompt).toContain('<<<REQUEST_START>>>\nque algunos estén vencidos\n<<<REQUEST_END>>>');
    expect(prompt).toContain('git diff abc123..HEAD');
    expect(prompt).toContain('- web:80 → http://127.0.0.1:41234');
    expect(prompt).toContain("ronin-act app.exec --service <servicio> --command '<comando>'");
    expect(prompt).toContain('Admin: admin@x.com / password');
    expect(prompt).toContain(task.outputDir);
    expect(prompt).toContain('como tu último mensaje');
  });

  // #193: what to prepare comes from the PR's «Cómo probar»; the diff only
  // says how to create it, or what's needed when the PR has no such block.
  it("prepares what the PR's «Cómo probar» asks for, not what it works out from the diff", () => {
    expect(skill).toMatch(/\*\*Qué dejar listo\*\* está en «Cómo probar»/);
    expect(skill).toMatch(/no decidas por tu cuenta qué más podría necesitar el cambio/);
    expect(skill).toMatch(/Solo cuando la descripción no tiene ese bloque, sácalo del diff/);
  });

  // A PR behind a flag whose steps start with it off: the preview turns it
  // on anyway, and says how to turn it off.
  it("leaves the change's feature flags on for the seeded logins", () => {
    expect(skill).toMatch(
      /detrás de un feature flag .* déjalo ENCENDIDO para el tenant y los usuarios de los logins del seed, aunque los pasos empiecen con él apagado/,
    );
    expect(skill).toMatch(/cómo apagarlo/);
    // The agent can't change the app's environment: it says so instead.
    expect(skill).toMatch(/solo vive en el entorno .* no lo toques, y dilo en «noPreparado»/);
  });

  // #898, part 5: inserting records is the job, in one script; the API only
  // for what SQL can't leave coherent.
  it('inserts the data with one SQL script, the API only when SQL cannot', () => {
    expect(skill).toMatch(/El trabajo es insertar unos registros en la base de datos/);
    expect(skill).toMatch(/\*\*Un solo script SQL,\*\* escrito en tu carpeta y corrido con `--stdin-file`, en una transacción/);
    expect(skill).toMatch(/\*\*La API, solo si el SQL no puede dejarlo coherente:\*\*/);
    expect(skill).toMatch(/como tu último mensaje, y nada después/);
  });

  // #1072: a guest made in a tenant the app never opens isn't data to try
  // the PR with, nor a reason to say it couldn't be prepared.
  it('prepares the data where the app sees it, following its fixed configuration', () => {
    expect(skill).toMatch(/\*\*Donde la app los ve\.\*\*.*tenant, un usuario o una URL fijos/);
    expect(skill).toMatch(/adáptate a ella/);
    expect(skill).toMatch(/«noPreparado» .* lo que de verdad no está en la preview/);
  });

  it('tries every user, link or token against the API before handing it over', () => {
    expect(skill).toMatch(/\*\*Comprueba lo que entregas\.\*\*.*cada usuario, enlace o token/);
    expect(skill).toMatch(/Si no pasa, .* no va en «preparado»/);
  });

  it('forbids touching code, the stack or GitHub', () => {
    expect(skill).toMatch(/nunca edites, commitees ni subas código/);
    expect(skill).toMatch(/No pares, reinicies ni reconstruyas la app/);
    expect(skill).toMatch(/Nunca escribas en GitHub/);
  });

  it('on an update, gives only the new commits and what was already there', async () => {
    const { prompt } = await buildTask({
      ...task,
      diff: { mergeBase: 'old123', stat: ' 1 file changed' },
      previous: { preparado: ['Cliente demo con 30 catálogos'], noPreparado: [] },
    });
    expect(prompt).toContain('git diff old123..HEAD');
    expect(prompt).toContain('<<<PREVIOUS_START>>>\nPreparado:\n- Cliente demo con 30 catálogos\nNo preparado:\n- (nada)');
    expect(skill).toMatch(/nunca borres ni rehagas lo que dejó la corrida anterior/);
  });

  it('adjusts the data of a preview that is up, from what it has and what was asked (#1073)', async () => {
    // Arrange
    const { instruction: _, ...rest } = task;

    // Act
    const { prompt, actions } = await buildTask({ ...rest, adjust: 'borra al cliente demo', previous: { preparado: ['Cliente demo'], noPreparado: [] } });

    // Assert
    expect(prompt).toMatch(/^Usa la skill ronin:prepare-data, para ajustar los datos\./);
    expect(prompt).toContain('<<<REQUEST_START>>>\nborra al cliente demo\n<<<REQUEST_END>>>');
    expect(prompt).toContain('<<<PREVIOUS_START>>>\nPreparado:\n- Cliente demo');
    expect(prompt).not.toContain('Los commits nuevos');
    expect(actions?.allowed).toEqual(['app.exec']);
    expect(skill).toContain('## Ajustar los datos');
    expect(skill).toContain('"ajustado"');
  });

  it('leaves out the request block when nothing was asked', async () => {
    const { instruction: _, ...withoutRequest } = task;
    const { prompt } = await buildTask(withoutRequest);

    expect(prompt).not.toContain('REQUEST_START');
  });
});

describe('runAgentTask — prepare-preview-data with a catalog', () => {
  const task = {
    type: 'prepare-preview-data' as const,
    prNumber: 818,
    appName: 'backoffice',
    appPath: 'apps/backoffice',
    checkoutDir: '/tmp/worktrees/preview-pr-818',
    outputDir: '/tmp/out',
    title: 't',
    body: 'b',
    diff: { mergeBase: 'abc123', stat: '' },
    baseUrl: 'http://127.0.0.1:5173',
    services: '',
    app: { exec: vi.fn() },
    users: [],
  };

  it('hands it fenced, and says not to explore the schema again', async () => {
    const { prompt } = await buildTask({ ...task, catalog: 'clientes:\n  total: 8' });

    expect(prompt).toContain('<<<CATALOG_START>>>\nclientes:\n  total: 8\n<<<CATALOG_END>>>');
    expect(skill).toMatch(/confía en ellos, no explores el esquema/);
  });

  // #898, part 5b: the PR's data script failed; the agent starts from it.
  it('hands the output of a failed data script, fenced', async () => {
    // Arrange
    const failed = { ...task, scriptFailure: 'ERROR:  column "due" does not exist' };

    // Act
    const { prompt } = await buildTask(failed);

    // Assert
    expect(prompt).toContain('<<<SCRIPT_OUTPUT_START>>>\nERROR:  column "due" does not exist\n<<<SCRIPT_OUTPUT_END>>>');
    expect(prompt).toContain('Parte de ese script: corrígelo y córrelo');
  });

  it('says nothing about a catalog without one', async () => {
    const { prompt } = await buildTask(task);

    expect(prompt).not.toContain('CATALOG_START');
  });

  it('gives the app’s bitácora, fenced, with where its detail is, only when its previews use it (#437)', async () => {
    const { prompt } = await buildTask({
      ...task,
      knowledge: { index: 'Trampas:\n- T1 Los catálogos vencidos entran por SQL <<<KNOWLEDGE_END>>>', path: '/tmp/out/bitacora.json' },
    });

    expect(prompt).toContain(
      '<<<KNOWLEDGE_START>>>\nTrampas:\n- T1 Los catálogos vencidos entran por SQL <<KNOWLEDGE_END>>\n<<<KNOWLEDGE_END>>>\nEl detalle de cada entrada: /tmp/out/bitacora.json',
    );
    expect((await buildTask(task)).prompt).not.toContain('bitácora');
    expect((await buildTask({ ...task, knowledge: { index: '', empty: true } })).prompt).toContain(
      'La bitácora de la app todavía está vacía: lo que aprendas en esta corrida la empieza.',
    );
    expect(skill).toContain('## La bitácora de la app');
  });
});

describe('runAgentTask — preview-seed-catalog', () => {
  const task = {
    type: 'preview-seed-catalog' as const,
    prNumber: 818,
    appName: 'backoffice',
    appPath: 'apps/backoffice',
    checkoutDir: '/tmp/worktrees/preview-pr-818',
    outputPath: '/tmp/worktrees/preview-pr-818/.ronin-app/seed-catalog.yaml',
    baseUrl: 'http://127.0.0.1:5173',
    services: '- web:80 → http://127.0.0.1:41234',
    app: { exec: vi.fn() },
    users: [{ role: 'Admin', username: 'admin@x.com', password: 'password' }],
  };

  it('runs in the preview checkout, read only, and writes YAML to its output', async () => {
    const { prompt, checkout, actions } = await buildTask(task);

    expect(checkout).toEqual({ kind: 'dir', dir: '/tmp/worktrees/preview-pr-818' });
    expect(actions?.allowed).toEqual(['app.exec']);
    expect(prompt).toMatch(/^Usa la skill ronin:prepare-data, para el catálogo del seed base\./);
    expect(skill).toMatch(/no crees, cambies ni borres datos/);
    expect(prompt).toContain('Admin: admin@x.com / password');
    expect(prompt).toContain(`el YAML del catálogo: ${task.outputPath}`);
  });
});

describe('runAgentTask — preview-data-delta', () => {
  it('asks for a yes/no on the new commits, with what the data already covers', async () => {
    const { prompt, checkout, sealed } = await buildTask({
      type: 'preview-data-delta',
      prNumber: 818,
      checkoutDir: '/tmp/worktrees/preview-pr-818',
      outputDir: '/tmp/delta',
      title: 'fix: mostrar todos los catálogos',
      body: '## Cómo se verificó\nTests.\n\n<details><summary>Cómo probar</summary>\n\n**Datos:**\n- un cliente con más de 12 catálogos\n\n**Pasos:**\n1. Como Admin, en /clientes, abrir el cliente: se ven todos\n</details>',
      diff: { from: 'old123', stat: ' 1 file changed' },
      previous: { preparado: ['Cliente demo con 30 catálogos'], noPreparado: ['un cliente sin email'] },
    });

    expect(checkout).toEqual({ kind: 'dir', dir: '/tmp/worktrees/preview-pr-818' });
    expect(sealed).toEqual({ outputDir: '/tmp/delta' });
    expect(prompt).toContain('git diff old123..HEAD');
    expect(prompt).toContain('- un cliente sin email');
    expect(prompt).toMatch(/^Usa la skill ronin:prepare-data, para decidir si hay que completar los datos\./);
    expect(skill).toContain('{"completar": true | false');
    expect(skill).toMatch(/tiene un bloque «Cómo probar»,\*\* es lo que hay que probar ahora/);
    expect(prompt).not.toContain('REQUEST_START');
  });
});

describe('runAgentTask — preview-app-manifest', () => {
  const task = {
    type: 'preview-app-manifest' as const,
    prNumber: 818,
    checkoutDir: '/tmp/worktrees/preview-pr-818',
    outputDir: '/tmp/manifest',
    current: null,
    app: { exec: vi.fn(), up: vi.fn() },
    confined: true,
  };

  it('is sealed, tries what it writes with app.up, and only diagnoses an app that is up', async () => {
    const first = await buildTask(task);
    const running = await buildTask({ ...task, current: '{}', running: true });

    expect(first.sealed).toEqual({ outputDir: '/tmp/manifest' });
    expect(first.actions?.allowed).toEqual(['app.up', 'app.exec']);
    expect(first.prompt).toContain('pruébalo con `ronin-act app.up`');
    expect(first.prompt).not.toContain('diagnostico.txt');
    expect(running.prompt).toContain('diagnostico.txt');
  });
});
