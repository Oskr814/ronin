import { describe, it, expect, vi, beforeEach } from 'vitest';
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
const openChange = vi.fn();
const openWorkChange = vi.fn(async () => ({ number: 45, url: 'https://github.com/northwind/shoppingcart/pull/45' }));
const comment = vi.fn(async () => ({ url: 'https://linear.app/x/c1' }));
// What a work of another tracker reads before its run (#501, B6a).
const conversation = vi.fn(async () => ({
  work: { key: 'ENG-12', url: 'https://linear.app/x/ENG-12', title: 'El total', body: 'Que sume el IVA' },
  comments: [{ author: 'Ana', body: 'También en el recibo', createdAt: new Date('2026-11-17T10:00:00Z') }],
}));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    planTasks: (...args: unknown[]) => planTasks(...args),
    openChange: (...args: unknown[]) => openChange(...args),
    openWorkChange: (...args: unknown[]) => openWorkChange(...(args as [])),
    comment: (...args: unknown[]) => comment(...(args as [])),
    conversation: (...args: unknown[]) => conversation(...(args as [])),
  }),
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

const getPullRequestStatus = vi.fn();
const addIssueAssignees = vi.fn();
vi.mock('@platform/github/github.js', () => ({
  getPullRequestStatus: (...args: unknown[]) => getPullRequestStatus(...args),
  addIssueAssignees: (...args: unknown[]) => addIssueAssignees(...args),
}));

const rm = vi.fn();
const writeFile = vi.fn();
vi.mock('node:fs/promises', () => ({
  rm: (...args: unknown[]) => rm(...args),
  writeFile: (...args: unknown[]) => writeFile(...args),
}));

const loadReviewCriteria = vi.fn();
vi.mock('../review/criteria.js', () => ({ loadReviewCriteria: (...args: unknown[]) => loadReviewCriteria(...args) }));

const { runAgentTask: run } = await import('@platform/agents/agent-task.js');
const { githubTaskIssue, sliceTask } = await import('./prompts.js');
// Each task runs through the real runAgentTask, with its checkout and
// `claude -p` mocked: what a test reads is the prompt it was handed.
const runAgentTask = (task: Parameters<typeof sliceTask>[0]) => run(sliceTask(task));
const buildTask = (task: Parameters<typeof sliceTask>[0]) => sliceTask(task).prepare();

beforeEach(() => {
  loadReviewCriteria.mockResolvedValue({ text: '# Criterio\n## No marcar\n- sin constantes en migraciones', blobHash: 'h' });
  vi.clearAllMocks();
  activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' });
  ensureWorktree.mockResolvedValue('/tmp/worktree');
  ensureExternalReviewWorktree.mockResolvedValue('/tmp/worktree');
  removeExternalReviewWorktree.mockResolvedValue(undefined);
  ensureTrustedFixWorktree.mockResolvedValue('/tmp/worktree');
  removeTrustedFixWorktree.mockResolvedValue(undefined);
  runAgent.mockResolvedValue(undefined);
  getPullRequestStatus.mockResolvedValue({ headRefName: 'ronin/228/slice-1' });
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

  it("opens the PR of a slice through the model, tied to its work without closing it; fix-issue's closes it (#501, B4)", async () => {
    const slice = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Add foo' });
    const fix = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(229), sliceIndex: 0, sliceTitle: 'Fix foo' });

    await slice.openChange!({ title: 'Slice 1', body: 'Cuerpo' });
    await fix.openChange!({ title: 'Arreglo', body: 'Cuerpo' });

    expect(openChange.mock.calls).toEqual([
      [228, 0, { branch: 'ronin/228/slice-1', base: 'main', title: 'Slice 1', body: 'Cuerpo', draft: false, closes: false }],
      [229, 0, { branch: 'ronin/229/slice-1', base: 'main', title: 'Arreglo', body: 'Cuerpo', draft: false, closes: true }],
    ]);
  });

  it('works an issue of another tracker by its key: its branch, what it reads, where it comments and its change (#501, B6a)', async () => {
    const ref = { connectionId: 'lin', kind: 'work' as const, id: 'b6a-uuid' };
    const issue = { number: null, target: ref, branch: 'eng-12', key: 'ENG-12' };

    const task = await buildTask({ type: 'fix-issue', issue, sliceIndex: 0, sliceTitle: 'Fix — El total' });
    await task.comment!('Una pregunta');
    await task.openChange!({ title: 'El total', body: 'Cuerpo' });

    expect(task.branch).toBe('ronin/eng-12/slice-1');
    expect(task.actions).toMatchObject({ issue: { number: null }, allowed: expect.arrayContaining(['issue.comment']) });
    expect(task.prompt).toContain('el issue ENG-12, para');
    expect(task.prompt).not.toContain('gh issue view');
    expect(task.prompt).toContain('Que sume el IVA');
    expect(task.prompt).toContain('También en el recibo');
    expect(comment).toHaveBeenCalledWith(ref, 'Una pregunta');
    expect(openChange).toHaveBeenCalledWith(ref, 0, expect.objectContaining({ branch: 'ronin/eng-12/slice-1', closes: true }));
    // Its run records its work, without an issue number (B6b).
    expect(sliceTask({ type: 'fix-issue', issue: { ...issue, workId: '77' }, sliceIndex: 0, sliceTitle: 'Fix' })).toMatchObject({
      workId: '77',
      workKey: 'ENG-12',
    });
    expect(sliceTask({ type: 'fix-issue', issue, sliceIndex: 0, sliceTitle: 'Fix' })).not.toHaveProperty('issueNumber');
  });

  it('stacks a later slice on the previous one, while that branch is on origin', async () => {
    remoteBranchExists.mockResolvedValue(true);
    const task = await buildTask({ type: 'implement-slice', issue: githubTaskIssue(228), sliceIndex: 1, sliceTitle: 'Add bar' });
    expect(task.actions).toMatchObject({ push: { baseRef: 'ronin/228/slice-1' }, pr: { base: 'ronin/228/slice-1' } });
  });

  it('lets fix-issue ask on its issue, closes it from the PR and asks for a status', async () => {
    activeRepo.mockReturnValue({
      productRepo: 'contoso/contoso',
      productRepoPath: '/tmp/repo',
      worktreeBasePath: '/tmp/worktrees',
      worktreeBaseRef: 'origin/develop',
    });
    const task = await buildTask({ type: 'fix-issue', issue: githubTaskIssue(228), sliceIndex: 0, sliceTitle: 'Fix foo' });

    expect(task.actions).toMatchObject({
      issue: { number: 228 },
      pr: { base: 'develop', draft: false },
      allowed: ['issue.comment', 'git.push', 'pr.create', 'services.up', 'services.run', 'result.report'],
    });
    expect(task.prompt).toContain('gh issue view 228 --comments');
    expect(task.prompt).toContain('la referencia que cierra el issue');
    expect(task.prompt).toContain('status "done"');
    expect(task.prompt).toContain('"ronin-ficha:"');
    expect(task.prompt).toContain('/antes-<n>.<ext>');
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

describe('sliceTask — plan (#257)', () => {
  it("reads the spec and may only leave the work's tasks, which go to the model", async () => {
    const { prompt, actions, tasks } = await buildTask({
      type: 'plan',
      issue: githubTaskIssue(228),
      specPaths: ['docs/ronin/specs/a.md', 'docs/ronin/specs/b.md'],
    });

    await tasks!(['La tabla', 'La pantalla']);

    expect(actions).toEqual({ threads: [], triggers: [], allowed: ['tasks.set', 'result.report'] });
    expect(planTasks).toHaveBeenCalledWith(228, ['La tabla', 'La pantalla']);
    expect(prompt).toContain('ronin:plan-slices');
    expect(prompt).toContain('- docs/ronin/specs/a.md\n- docs/ronin/specs/b.md');
    expect(prompt).not.toContain('## Slices');
  });
});

describe('sliceTask — revise-spec (#241, #257)', () => {
  const mention = { id: 77, kind: 'review' as const, body: '@ronin-agent sumá al alcance separar los clientes', reactionsEyes: 0, authorLogin: 'persona' };

  it('works on the spec branch as origin has it, with the mention fenced as data', async () => {
    const task = await buildTask({ type: 'revise-spec', spec: 1026, prNumber: 1027, mentions: [mention], outDir: '/tmp/out' });
    expect(task.branch).toBe('ronin/1026/spec');
    expect(task.checkout).toEqual({ kind: 'pr-branch' });
    expect(task.prompt).toContain('ronin:revise-spec');
    expect(task.prompt).toContain('spec del PR #1027');
    expect(task.prompt).toContain('(id 77, kind "review")');
    expect(task.prompt).toContain('sumá al alcance separar los clientes');
    expect(task.prompt).toContain('/tmp/out/mockup.html');
    expect(task.prompt).toContain(COMMIT_STYLE_RULE);
  });

  it('only adds commits on top, answers each mention, and leaves the mockup in its output directory', async () => {
    const task = await buildTask({ type: 'revise-spec', spec: 1026, prNumber: 1027, mentions: [mention], outDir: '/tmp/out' });
    expect(task.actions).toMatchObject({
      prNumber: 1027,
      headRef: 'ronin/1026/spec',
      push: { mode: 'fast-forward' },
      triggers: [{ id: 77, kind: 'review' }],
      allowed: ['pr.reply', 'pr.comment', 'pr.update-body', 'git.push', 'result.report'],
    });
    expect(task.sealed).toEqual({ outputDir: '/tmp/out' });
  });
});

describe('sliceTask — write-spec (#257)', () => {
  it('opens a PR assigned to ronin from its own branch, not a draft (approving it is the go), or asks on the issue', async () => {
    const task = await buildTask({
      type: 'write-spec',
      issue: { number: 900, target: 900, branch: 900, key: 'acme/tienda#900' },
      appName: 'backoffice',
      trigger: [{ id: 5, kind: 'issue', body: '/spec backoffice', reactionsEyes: 0, authorLogin: 'persona' }],
      outDir: '/tmp/spec-out',
    });
    expect(task.checkout).toEqual({ kind: 'branch', baseBranch: 'origin/main' });
    expect(task.actions).toMatchObject({
      headRef: 'ronin/900/spec',
      push: { mode: 'branch', baseRef: 'origin/main' },
      pr: { base: 'main', draft: false, assignee: 'ronin-agent' },
      issue: { number: 900 },
      allowed: ['issue.comment', 'git.push', 'pr.create', 'services.up', 'services.run', 'result.report'],
    });
    expect(task.sealed).toEqual({ outputDir: '/tmp/spec-out' });
    expect(task.prompt).toContain('ronin:write-spec');
    expect(task.prompt).toContain('/tmp/spec-out/mockup.html');
    expect(task.prompt).toContain('aprobalo: esa es la señal');
    expect(task.prompt).toContain('status "done"');
    expect(task.openChange).toBeUndefined();
  });

  it("with the issue in the model, opens the PR as the work's change and assigns it to ronin (#501, B7b)", async () => {
    const task = await buildTask({
      type: 'write-spec',
      issue: { number: 900, target: 900, branch: 900, key: 'acme/tienda#900' },
      inModel: true,
      appName: 'backoffice',
      trigger: [{ id: 5, kind: 'issue', body: '/spec backoffice', reactionsEyes: 0, authorLogin: 'persona' }],
      outDir: '/tmp/spec-out',
    });

    const opened = await task.openChange!({ title: 'Spec: backoffice', body: 'El spec' });

    expect(opened).toEqual({ number: 45, url: 'https://github.com/northwind/shoppingcart/pull/45' });
    expect(openWorkChange).toHaveBeenCalledWith(900, { branch: 'ronin/900/spec', base: 'main', title: 'Spec: backoffice', body: 'El spec', draft: false });
    expect(addIssueAssignees).toHaveBeenCalledWith(45, ['ronin-agent']);
  });

  it("on a work of another tracker, reads it in the prompt, comments through the model and opens the work's change (#501, B7c)", async () => {
    const ref = { connectionId: 'conn-linear', kind: 'work', id: 'uuid-12' };
    const task = await buildTask({
      type: 'write-spec',
      issue: { number: null, target: ref, branch: 'eng-12', key: 'ENG-12', workId: '7' },
      appName: 'backoffice',
      trigger: [{ id: 5, kind: 'command', body: '/spec backoffice', reactionsEyes: 0, authorLogin: 'persona' }],
      outDir: '/tmp/spec-out',
    });

    await task.comment!('Falta saber el formato');
    await task.openChange!({ title: 'Spec: el total', body: 'El spec' });

    expect(task.actions).toMatchObject({ headRef: 'ronin/eng-12/spec', issue: { number: null } });
    expect(task.prompt).toContain('el issue ENG-12');
    expect(task.prompt).toContain('Que sume el IVA');
    expect(task.prompt).toContain('no la escribas');
    expect(comment).toHaveBeenCalledWith(ref, 'Falta saber el formato');
    expect(openWorkChange).toHaveBeenCalledWith(ref, { branch: 'ronin/eng-12/spec', base: 'main', title: 'Spec: el total', body: 'El spec', draft: false });
  });
});
