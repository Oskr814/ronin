import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeRepo } from '@domains/model/__tests__/fake-repo.js';
import { AGENT_NOTES_REMINDER, COMMIT_STYLE_RULE, PR_BODY_RULE, PR_BODY_SECTIONS } from '@platform/agents/prompts.js';

vi.mock('@platform/config/config.js', () => ({
  config: {
    worktreeBaseRef: 'origin/main',
    externalReviewWorkerModel: 'sonnet',
    githubLogin: 'ronin-agent',
    specDir: 'docs/ronin',
  },
  agentModelFor: (taskType: string) => `model-for-${taskType}`,
  agentEffortFor: (taskType: string) => `effort-for-${taskType}`,
  reviewWorkerModel: () => 'sonnet',
}));

const planTasks = vi.fn();
// The work's tasks as the model has them; without detail by default (#1002).
const slices = vi.fn(async (_target: unknown): Promise<unknown[]> => []);
const openChange = vi.fn();
// What a slice's run stages for ronin to publish (#1220).
const stageCommit = vi.fn(async (..._args: unknown[]) => {});
const stageChange = vi.fn(async (..._args: unknown[]) => true);
vi.mock('@domains/model/staged.js', () => ({
  stageForPr: async () => null,
  stageCommit: (...args: unknown[]) => stageCommit(...args),
  stageChange: (...args: unknown[]) => stageChange(...args),
}));
const openWorkChange = vi.fn(async () => ({ number: 45, url: 'https://github.com/northwind/shoppingcart/pull/45' }));
// What a work of another tracker reads before its run (#501, B6a).
const conversation = vi.fn(async () => ({
  work: { key: 'ENG-12', url: 'https://linear.app/x/ENG-12', title: 'El total', body: 'Que sume el IVA' },
  comments: [{ author: 'Ana', body: 'También en el recibo', createdAt: new Date('2026-11-17T10:00:00Z') }],
}));
// A work's technical proposal (#839), with the estimate its rules give.
const propose = vi.fn(async () => {});
const estimateWork = vi.fn(async (proposal: unknown) => ({ proposal, estimate: { scope: 'A1', reasons: [] }, app: 'webapp', at: 'ahora' }));
vi.mock('@domains/develop/autonomy/propose.js', () => ({ estimateWork: (proposal: unknown) => estimateWork(proposal) }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    planTasks: (...args: unknown[]) => planTasks(...args),
    slices: (target: unknown) => slices(target),
    propose: (...args: unknown[]) => propose(...(args as [])),
    openChange: (...args: unknown[]) => openChange(...args),
    openWorkChange: (...args: unknown[]) => openWorkChange(...(args as [])),
    conversation: (...args: unknown[]) => conversation(...(args as [])),
  }),
}));

// What people answered when they unblocked a work (#1189); none by default.
const blockAnswers = vi.fn(async (..._args: unknown[]): Promise<Array<{ at: Date; answer: string }>> => []);
const workContext = vi.fn(async (..._args: unknown[]): Promise<{ text: string; by: string | null } | null> => null);
vi.mock('@domains/model/work-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/model/work-context.js')>()),
  workContext: (...args: unknown[]) => workContext(...args),
}));
vi.mock('@domains/model/block-detail.js', () => ({ blockAnswers: (...args: unknown[]) => blockAnswers(...args) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));

// The branch a work was delegated on (#1040); none by default.
const workBase = vi.fn(async (_target: unknown): Promise<{ branch: string } | null> => null);
vi.mock('@domains/model/work-base.js', () => ({ workBase: (target: unknown) => workBase(target) }));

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

// The repo's code integration, the fake (#970): pull request #229 is slice 1 of #228.
const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));

const rm = vi.fn();
const writeFile = vi.fn();
vi.mock('node:fs/promises', () => ({
  rm: (...args: unknown[]) => rm(...args),
  writeFile: (...args: unknown[]) => writeFile(...args),
}));

const loadReviewCriteria = vi.fn();
vi.mock('@domains/review/criteria.js', () => ({ loadReviewCriteria: (...args: unknown[]) => loadReviewCriteria(...args) }));

const { githubTaskIssue, sliceTask } = await import('../prompts.js');
// What a test reads is the prompt each task builds, with its checkout
// mocked.
const buildTask = (task: Parameters<typeof sliceTask>[0]) => sliceTask(task).prepare();

beforeEach(async () => {
  loadReviewCriteria.mockResolvedValue({ text: '# Criterio\n## No marcar\n- sin constantes en migraciones', blobHash: 'h' });
  vi.clearAllMocks();
  activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' });
  ensureWorktree.mockResolvedValue('/tmp/worktree');
  ensureExternalReviewWorktree.mockResolvedValue('/tmp/worktree');
  removeExternalReviewWorktree.mockResolvedValue(undefined);
  ensureTrustedFixWorktree.mockResolvedValue('/tmp/worktree');
  removeTrustedFixWorktree.mockResolvedValue(undefined);
  runAgent.mockResolvedValue(undefined);
  const repo = fakeRepo('contoso/contoso');
  fake.repo = repo;
  await repo.open({ branch: 'ronin/228/slice-1', number: 229 });
  rm.mockResolvedValue(undefined);
  writeFile.mockResolvedValue(undefined);
});

describe('sliceTask — implementing with the skill (#257)', () => {
  it("builds slice 0 on the active repo's own worktreeBaseRef, and opens its PR there", async () => {
    activeRepo.mockReturnValue({
      productRepo: 'contoso/contoso',
      productRepoPath: '/tmp/repo',
      worktreeBasePath: '/tmp/worktrees',
      worktreeBaseRef: 'origin/develop',
    });
    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Add foo' });

    expect(task.checkout).toEqual({ kind: 'branch', baseBranch: 'origin/develop' });
    expect(task.actions).toMatchObject({
      headRef: 'ronin/228/slice-1',
      push: { mode: 'branch', baseRef: 'origin/develop' },
      pr: { base: 'develop', draft: false },
      allowed: ['git.push', 'pr.create', 'services.up', 'services.run', 'result.report'],
    });
    expect(task.actions).not.toHaveProperty('issue');
    expect(task.prompt).toContain('ronin:implement');
    expect(task.prompt).toContain('<<<SLICE_START>>>Add foo<<<SLICE_END>>>');
    // Its PR never closes the issue: ronin does, after the last slice.
    expect(task.prompt).toContain('no cierra el issue: ronin le pone en la primera línea la referencia');
  });

  it('gives a slice the detail its plan left, and the slices it needs (#1002)', async () => {
    slices.mockResolvedValueOnce([
      { index: 0, title: 'La tabla', checked: true, prNumber: 40 },
      { index: 1, title: 'La pantalla', checked: false, prNumber: null, detail: { body: 'Lista los pedidos.\n\n- Con filtros', dependsOn: [1] } },
    ]);

    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 1, sliceTitle: 'La pantalla' });

    expect(slices).toHaveBeenCalledWith(228);
    expect(task.prompt).toContain('<<<DETALLE_START>>>\nLista los pedidos.\n\n- Con filtros\n<<<DETALLE_END>>>');
    expect(task.prompt).toContain('Depende de las slices 1');
  });

  it('says nothing of a detail a slice without one does not have', async () => {
    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Add foo' });

    expect(task.prompt).not.toContain('DETALLE');
  });

  it("stages a slice's push and PR for ronin to publish, tied to its work without closing it; fix-issue's closes it (#1220, #501 B4)", async () => {
    // Arrange
    const slice = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Add foo' });
    const fix = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(229), sliceIndex: 0, sliceTitle: 'Fix foo' });

    // Act
    await slice.stage!.commit({ sha: 'a1', branch: 'ronin/228/slice-1', lease: null });
    await slice.stage!.change!({ title: 'Slice 1', body: 'Cuerpo' });
    await fix.stage!.commit({ sha: 'b2', branch: 'ronin/229/slice-1', lease: null });

    // Assert
    expect(slice.openChange).toBeUndefined();
    expect(stageCommit.mock.calls).toEqual([
      [{}, 'contoso/contoso', 228, 0, { sha: 'a1', branch: 'ronin/228/slice-1', lease: null, base: 'main', closes: false }],
      [{}, 'contoso/contoso', 229, 0, { sha: 'b2', branch: 'ronin/229/slice-1', lease: null, base: 'main', closes: true }],
    ]);
    expect(stageChange).toHaveBeenCalledWith({}, 'contoso/contoso', 228, 0, { title: 'Slice 1', body: 'Cuerpo' });
  });

  it('works an issue of another tracker by its key: its branch, what it reads and its change, never commenting (#501, B6a, #1189)', async () => {
    const ref = { connectionId: 'lin', kind: 'work' as const, id: 'b6a-uuid' };
    const issue = { number: null, target: ref, branch: 'eng-12', key: 'ENG-12' };

    const task = await buildTask({ type: 'fix-issue', issue, sliceIndex: 0, sliceTitle: 'Fix — El total' });
    await task.stage!.commit({ sha: 'c3', branch: 'ronin/eng-12/slice-1', lease: null });

    expect(task.branch).toBe('ronin/eng-12/slice-1');
    expect(task.actions?.allowed).not.toContain('issue.comment');
    expect(task.comment).toBeUndefined();
    expect(task.prompt).toContain('el issue ENG-12, para');
    expect(task.prompt).not.toContain('gh issue view');
    expect(task.prompt).toContain('Que sume el IVA');
    expect(task.prompt).toContain('También en el recibo');
    expect(stageCommit).toHaveBeenCalledWith({}, 'contoso/contoso', ref, 0, expect.objectContaining({ branch: 'ronin/eng-12/slice-1', closes: true }));
    // Its run records its work, without an issue number (B6b).
    expect(sliceTask({ type: 'fix-issue', issue: { ...issue, workId: '77' }, sliceIndex: 0, sliceTitle: 'Fix' })).toMatchObject({
      workId: '77',
      workKey: 'ENG-12',
    });
    expect(sliceTask({ type: 'fix-issue', issue, sliceIndex: 0, sliceTitle: 'Fix' })).not.toHaveProperty('issueNumber');
  });

  it('gives the next run of a work of another tracker what a person answered when unblocking it (#1189)', async () => {
    const ref = { connectionId: 'lin', kind: 'work' as const, id: 'b6a-uuid' };
    blockAnswers.mockResolvedValueOnce([{ at: new Date('2026-12-20T10:00:00Z'), answer: 'En el bucket de reportes' }]);

    const task = await buildTask({
      type: 'fix-issue',
      issue: { number: null, target: ref, branch: 'eng-12', key: 'ENG-12', workId: '77' },
      sliceIndex: 0,
      sliceTitle: 'Fix',
    });

    expect(blockAnswers).toHaveBeenCalledWith(expect.anything(), '77');
    expect(task.prompt).toContain('al destrabarlo');
    expect(task.prompt).toContain('En el bucket de reportes');
  });

  it('gives every run of a work of another tracker what was agreed when delegating it, once', async () => {
    // Arrange: its comment on the issue, as the tracker gives it back.
    const issue = { number: null, target: { connectionId: 'lin', kind: 'work' as const, id: 'b6a-uuid' }, branch: 'eng-12', key: 'ENG-12', workId: '77' };
    const agreed = { text: 'Solo el carrito; el recibo queda fuera', by: 'ana' };
    const read = {
      work: { key: 'ENG-12', url: 'https://linear.app/x/ENG-12', title: 'El total', body: 'Que sume el IVA' },
      comments: [
        { author: 'ronin', createdAt: new Date(0), body: '**Contexto con el que se le delegó a ronin**\n\nSolo el carrito; el recibo queda fuera' },
        { author: 'luis', createdAt: new Date(0), body: 'También en el recibo' },
      ],
    };
    workContext.mockResolvedValueOnce(agreed).mockResolvedValueOnce(agreed);
    conversation.mockResolvedValueOnce(read).mockResolvedValueOnce(read);

    // Act
    const fix = await buildTask({ type: 'fix-issue', issue, sliceIndex: 0, sliceTitle: 'Fix' });
    const slice = await buildTask({ type: 'implement-slice', issue, sliceIndex: 0, sliceTitle: 'Uno' });

    // Assert
    for (const { prompt } of [fix, slice]) {
      expect(prompt).toContain('Lo que se acordó al delegártelo');
      expect(prompt.split('el recibo queda fuera')).toHaveLength(2);
      expect(prompt).toContain('También en el recibo');
    }
  });

  it('stacks a later slice on the previous one, while that branch is on origin', async () => {
    remoteBranchExists.mockResolvedValue(true);
    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 1, sliceTitle: 'Add bar' });
    expect(task.actions).toMatchObject({ push: { baseRef: 'ronin/228/slice-1' }, pr: { base: 'ronin/228/slice-1' } });
  });

  it('starts from the root once the previous slice merged, though its branch is still on origin', async () => {
    // Arrange: a repo that doesn't delete the branches it merges.
    remoteBranchExists.mockResolvedValue(true);
    slices.mockResolvedValueOnce([
      { index: 0, title: 'La tabla', checked: true, prNumber: 40 },
      { index: 1, title: 'La pantalla', checked: false, prNumber: null },
    ]);

    // Act
    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 1, sliceTitle: 'La pantalla' });

    // Assert
    expect(task.checkout).toEqual({ kind: 'branch', baseBranch: 'origin/main' });
    expect(task.actions).toMatchObject({ push: { baseRef: 'origin/main' }, pr: { base: 'main' } });
  });

  it('does not start from a slice discarded and done again: from the one before it, or the root (#1423)', async () => {
    // Arrange
    remoteBranchExists.mockResolvedValue(true);
    const again = [
      { index: 1, title: 'La pantalla', checked: false, discarded: true, prNumber: 41 },
      { index: 2, title: 'La pantalla', checked: false, prNumber: null },
    ];
    const build = () => buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 2, sliceTitle: 'La pantalla' });

    // Act
    slices.mockResolvedValueOnce([{ index: 0, title: 'La tabla', checked: false, prNumber: 40 }, ...again]);
    const onOpen = await build();
    slices.mockResolvedValueOnce([{ index: 0, title: 'La tabla', checked: true, prNumber: 40 }, ...again]);
    const onRoot = await build();

    // Assert
    expect(onOpen.actions).toMatchObject({ headRef: 'ronin/228/slice-3', pr: { base: 'ronin/228/slice-1' } });
    expect(onRoot.actions).toMatchObject({ headRef: 'ronin/228/slice-3', pr: { base: 'main' } });
  });

  it('lets fix-issue ask in its report, never on its issue, closes it from the PR and asks for a status (#1189)', async () => {
    activeRepo.mockReturnValue({
      productRepo: 'contoso/contoso',
      productRepoPath: '/tmp/repo',
      worktreeBasePath: '/tmp/worktrees',
      worktreeBaseRef: 'origin/develop',
    });
    const task = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Fix foo' });

    expect(task.actions).toMatchObject({
      pr: { base: 'develop', draft: false },
      allowed: ['work.propose', 'git.push', 'pr.create', 'services.up', 'services.run', 'result.report'],
    });
    expect(task.actions).not.toHaveProperty('issue');
    expect(task.prompt).toContain('gh issue view 228 --comments');
    expect(task.prompt).toContain('la referencia que cierra el issue');
    expect(task.prompt).toContain('status "done"');
    expect(task.prompt).toContain('waitingFor "answer"');
    expect(task.prompt).toContain('Nunca comentes en el issue');
    expect(task.prompt).toContain('"ronin-ficha:"');
    expect(task.prompt).toContain('/antes-<n>.<ext>');
  });

  it('starts fix-issue from the branch it was delegated on, and opens its PR against it (#1040)', async () => {
    workBase.mockResolvedValueOnce({ branch: 'ronin/app-123-total' });
    remoteBranchExists.mockResolvedValueOnce(true);

    const task = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Fix foo' });

    expect(remoteBranchExists).toHaveBeenCalledWith('ronin/app-123-total');
    expect(task.checkout).toEqual({ kind: 'branch', baseBranch: 'origin/ronin/app-123-total' });
    expect(task.actions).toMatchObject({ push: { mode: 'branch', baseRef: 'origin/ronin/app-123-total' }, pr: { base: 'ronin/app-123-total' } });
    expect(task.prompt).toContain('La rama base no es la principal: es "ronin/app-123-total"');
  });

  it('starts from the main branch when the branch it was delegated on is gone (#1040)', async () => {
    workBase.mockResolvedValueOnce({ branch: 'ronin/app-123-total' });
    remoteBranchExists.mockResolvedValueOnce(false);

    const task = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Fix foo' });

    expect(task.checkout).toEqual({ kind: 'branch', baseBranch: 'origin/main' });
    expect(task.prompt).not.toContain('La rama base no es la principal');
  });

  it.each([
    ['implement-slice', 'Add foo'],
    ['fix-issue', 'Fix foo'],
  ] as const)('gives %s the PR body and commit rules', async (type, sliceTitle) => {
    const { prompt } = await buildTask({ type, issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle });
    expect(prompt).toContain(PR_BODY_RULE);
    for (const heading of PR_BODY_SECTIONS) expect(prompt).toContain(`"## ${heading}"`);
    expect(prompt).toContain(COMMIT_STYLE_RULE);
    expect(prompt).not.toContain('gh pr create');
    expect(prompt).not.toContain('RONIN_STATUS');
  });
});

// #740: an issue's images go where the PR says what it delivers, or where its template asks for them.
it("puts the issue's images under «Qué entrega»", async () => {
  const { prompt } = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Fix foo' });

  expect(prompt).toContain('bajo "## Qué entrega" (o la sección de capturas del template del repositorio)');
  expect(prompt).not.toContain('## Qué cambió');
});

// #991: the agent names the branch as the repository's rules ask, once.
describe('the branch name', () => {
  it("asks to follow the repository's rules while the branch has only ronin's name", async () => {
    const { prompt } = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Fix foo' });

    expect(prompt).toContain('ronin calls this branch "ronin/228/slice-1"');
    expect(prompt).toContain('git switch -c <name>');
    expect(prompt).toContain("the work's key (#228)");
  });

  it('works on the name it already has, the PR base of the next slice included', async () => {
    const { setBranchNames, clearBranchNames } = await import('@platform/git/branch-names.js');
    setBranchNames('contoso/contoso', { 'ronin/228/slice-1': 'feat/228-exportar', 'ronin/228/slice-2': 'feat/228-descargar' });
    remoteBranchExists.mockResolvedValue(true);

    const second = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 1, sliceTitle: 'Descargar' });

    expect(second.prompt).not.toContain('ronin calls this branch');
    expect(second.prompt).toContain('Trabajas en la rama "feat/228-descargar", sobre "feat/228-exportar"');
    expect(second.actions).toMatchObject({ pr: { base: 'feat/228-exportar' } });
    clearBranchNames();
  });
});

describe('a spec approved in ronin (#1141), which is not in the checkout', () => {
  it('goes whole to the plan, each file between marks', async () => {
    // Arrange
    const specFiles = [
      { path: 'spec.md', content: '# Descuentos\n\nR1. Por cliente.' },
      { path: 'design.md', content: '# Cómo' },
    ];

    // Act
    const { prompt } = await buildTask({ type: 'plan', issue: githubTaskIssue(228), specPaths: [], specFiles });

    // Assert
    expect(prompt).toContain('aprobado en ronin: no están en este checkout');
    expect(prompt).toContain('spec.md:\n<<<SPEC_FILE_START>>>\n# Descuentos\n\nR1. Por cliente.\n<<<SPEC_FILE_END>>>');
    expect(prompt).toContain('design.md:\n<<<SPEC_FILE_START>>>\n# Cómo\n<<<SPEC_FILE_END>>>');
    expect(prompt).not.toContain('dentro de este checkout:');
  });

  it('goes with each part, for its requirements', async () => {
    // Arrange
    const spec = async () => [{ path: 'spec.md', content: 'R1. Por cliente.' }];

    // Act
    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Add foo', spec });

    // Assert
    expect(task.prompt).toContain('<<<SPEC_FILE_START>>>\nR1. Por cliente.\n<<<SPEC_FILE_END>>>');
  });
});

describe('runAgentTask — agent-notes reminder', () => {
  it('is NOT included for plan', async () => {
    const { prompt } = await buildTask({ type: 'plan', issue: githubTaskIssue(228), specPaths: ['docs/ronin/specs/foo.md'] });
    expect(prompt).not.toContain(AGENT_NOTES_REMINDER);
  });
});

describe('sliceTask — fix-e2e (#257)', () => {
  it("amends its own PR's commit on the PR branch, with the fix-ci skill", async () => {
    const { checkout, actions, prompt } = await buildTask({ type: 'fix-e2e', issue: githubTaskIssue(228), prNumber: 229 });

    expect(checkout).toEqual({ kind: 'pr-branch' });
    expect(actions).toMatchObject({
      prNumber: 229,
      headRef: 'ronin/228/slice-1',
      push: { mode: 'amend' },
      allowed: ['git.push', 'services.up', 'services.run', 'result.report'],
    });
    expect(prompt).toContain('ronin:fix-ci');
    expect(prompt).not.toContain('git push');
  });
});

// The self-review is for tasks that answer a review (review/prompts.ts).
describe('runAgentTask — no self-review', () => {
  it('is not added to tasks that do not answer a review', async () => {
    const { prompt } = await buildTask({ type: 'fix-e2e', issue: githubTaskIssue(228), prNumber: 229 });

    expect(prompt).not.toContain('Self-review');
    expect(loadReviewCriteria).not.toHaveBeenCalled();
  });
});

describe('sliceTask — plan (#257)', () => {
  it("reads the spec and may only leave the work's tasks, which go to the model", async () => {
    const { prompt, actions, tasks } = await buildTask({
      type: 'plan',
      issue: githubTaskIssue(228),
      specPaths: ['docs/ronin/specs/a.md', 'docs/ronin/specs/b.md'],
    });

    const slices = [{ title: 'La tabla', body: 'Crea la tabla.', dependsOn: [] }];

    await tasks!(slices);

    expect(actions).toEqual({ threads: [], triggers: [], allowed: ['work.propose', 'tasks.set', 'result.report'] });
    expect(planTasks).toHaveBeenCalledWith(228, slices);
    expect(prompt).toContain('ronin:plan-slices');
    expect(prompt).toContain('- docs/ronin/specs/a.md\n- docs/ronin/specs/b.md');
    expect(prompt).not.toContain('## Slices');
  });
});

describe('sliceTask — the technical proposal (#839)', () => {
  const proposal = {
    files: ['src/total.ts'],
    creates: { screen: false, route: false, endpoint: false },
    schema: false,
    dependencies: [],
    integrations: [],
    approach: 'Sumar el IVA en el total',
    ruleDefined: true,
    found: true,
  };

  it.each<[string, () => Parameters<typeof sliceTask>[0]]>([
    ['plan', () => ({ type: 'plan', issue: githubTaskIssue(228), specPaths: ['docs/ronin/specs/a.md'] })],
    ['fix-issue', () => ({ type: 'fix-issue', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Fix foo' })],
  ])('%s leaves it in its work, with its estimate', async (_, input) => {
    const task = await buildTask(input());

    await task.propose!(proposal);

    expect(task.actions?.allowed).toContain('work.propose');
    expect(propose).toHaveBeenCalledWith(228, expect.objectContaining({ proposal, estimate: { scope: 'A1', reasons: [] }, app: 'webapp' }));
  });

  it("a later slice doesn't: its work has the plan's", async () => {
    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 1, sliceTitle: 'Add bar' });

    expect(task.actions?.allowed).not.toContain('work.propose');
    expect(task.propose).toBeUndefined();
  });
});
