import { describe, expect, it, vi } from 'vitest';
import type { Comment } from '../../src/platform/commands/comment.js';
import type { StoredChange } from '../../src/domains/review/companion/changes-store.js';

// The scripted claude of the demo (#1018) reads ronin's prompts with
// regexes: the skill, the branch, where its output goes, the threads it
// answers. Here they meet the prompts ronin really builds, so a change to a
// prompt breaks this test instead of the demo. Here and not next to it:
// platform/ may not import the domains.

// Without the database: the branch a work was delegated on, the detail of its slices, and the bitácora.
vi.mock('../../src/domains/model/work-base.js', () => ({ workBase: async () => null }));
vi.mock('../../src/domains/model/writes.js', async (original) => ({
  ...(await original<typeof import('../../src/domains/model/writes.js')>()),
  modelWrites: () => ({ slices: async () => [] }),
}));
vi.mock('../../src/domains/knowledge/code.js', async (original) => ({
  ...(await original<typeof import('../../src/domains/knowledge/code.js')>()),
  withCodeKnowledge: <T>(task: T) => task,
}));

const { PROMPT, skillOf, namedBranch } = await import('../../src/platform/integrations/claude/simulator/scripted/skills.js');
const { presentedPaths, specDirOf } = await import('../../src/platform/integrations/claude/simulator/scripted/live.js');
const { withActiveRepo } = await import('../../src/platform/agents/repo-context.js');
const { sliceTask, githubTaskIssue } = await import('../../src/domains/develop/slices/prompts.js');
const { commandTask } = await import('../../src/domains/develop/prompts.js');
const { reviewTask } = await import('../../src/domains/review/prompts.js');
const { runTrailerRule } = await import('../../src/platform/agents/agent-task.js');
const { presentText, changeText } = await import('../../src/domains/review/companion/prompts.js');
const { introOf, turnText } = await import('../../src/domains/spec/turn.js');

const REPO = 'northwind/shoppingcart';
const entry = { productRepo: REPO, productRepoPath: '/tmp/northwind-shoppingcart' };

// The prompt of a run, as ronin builds it for that task, in its repo.
const promptOf = (task: () => { prepare(): Promise<{ prompt: string }> }) => withActiveRepo(entry, async () => (await task().prepare()).prompt);

const fromDashboard = (id: number, body: string): Comment => ({ id, kind: 'command', body, reactionsEyes: 0, authorLogin: 'ana' });

describe("the scripted claude reads ronin's prompts", () => {
  it('plan-slices: the skill', async () => {
    const prompt = await promptOf(() => sliceTask({ type: 'plan', issue: githubTaskIssue(7), specPaths: ['docs/specs/filtro/spec.md'] }));

    expect(skillOf(prompt)).toBe('plan-slices');
  });

  it('implement, on an issue assigned directly: the skill, its branch and that it asks for a status', async () => {
    const prompt = await promptOf(() => sliceTask({ type: 'fix-issue', issue: githubTaskIssue(7), sliceIndex: 0, sliceTitle: 'Filtro por estado' }));

    expect(skillOf(prompt)).toBe('implement');
    expect(namedBranch(prompt)).toMatch(/^ronin\/.*7/);
    expect(PROMPT.asksStatus.test(prompt)).toBe(true);
  });

  it('implement, a slice of a plan: the skill, its branch and its status, which says what it waits for (#1189)', async () => {
    const prompt = await promptOf(() => sliceTask({ type: 'implement-slice', issue: githubTaskIssue(7), sliceIndex: 0, sliceTitle: 'Filtro por estado' }));

    expect(skillOf(prompt)).toBe('implement');
    expect(namedBranch(prompt)).toMatch(/^ronin\/.*7/);
    expect(PROMPT.asksStatus.test(prompt)).toBe(true);
  });

  it("the trailer of a run's commits, in personal mode", () => {
    const rule = runTrailerRule('Ronin-Run: run-1');

    expect(PROMPT.trailer.exec(rule)?.[1]).toBe('Ronin-Run: run-1');
  });

  it('review-pr: the skill and where its output goes', async () => {
    const outputPath = '/tmp/ronin-review/findings.json';
    const task = () =>
      reviewTask({
        type: 'review-pr',
        decide: 'person',
        prNumber: 12,
        headRefName: 'guardar-carrito',
        headSha: 'a'.repeat(40),
        baseRefName: 'main',
        threadHistory: [],
        mentions: [],
        canExecute: false,
        criteria: {
          text: 'Los criterios.',
          common: 'Los criterios.',
          agents: [{ name: 'correctness', description: 'Los bugs.', incrementalOnly: false, body: 'Busca bugs.' }],
        },
        diff: { mergeBase: 'b'.repeat(40), stat: ' src/cart.ts | 2 +-' },
        outputPath,
        agentsPath: '/tmp/ronin-review/agents.json',
        scope: { mode: 'full' },
      });

    const prompt = await promptOf(task);

    expect(skillOf(prompt)).toBe('review-pr');
    expect(PROMPT.reviewOutput.exec(prompt)?.[1]).toBe(outputPath);
  });

  it('fix-findings: the skill, its branch, the threads and what the dashboard asked', async () => {
    const task = () =>
      reviewTask({
        type: 'fix-findings',
        from: 'person',
        pr: 'other',
        prNumber: 12,
        headRefName: 'guardar-carrito',
        asked: [fromDashboard(301, 'Ajustar')],
        openThreads: [{ id: 'T_1', commentId: 4001, body: 'Falta el caso vacío.' }],
      });

    const prompt = await promptOf(task);

    expect(skillOf(prompt)).toBe('fix-findings');
    expect(namedBranch(prompt)).toBe('guardar-carrito');
    expect([...prompt.matchAll(PROMPT.thread)].map((m) => Number(m[1]))).toEqual([4001]);
    expect([...prompt.matchAll(PROMPT.asked)].map((m) => Number(m[1]))).toEqual([301]);
  });

  it('resolve-conflicts: the skill, the branch it merges and where its output goes', async () => {
    const outputPath = '/tmp/ronin-conflicts/resolution.json';
    const task = () =>
      commandTask({
        type: 'resolve-conflicts',
        prNumber: 12,
        checkoutDir: '/tmp/ronin-conflicts/checkout',
        outputPath,
        headRefName: 'ronin/issue-7',
        headSha: 'c'.repeat(40),
        baseRefName: 'main',
        title: 'Filtro por estado',
        body: '',
        conflictedFiles: ['src/cart.ts'],
      });

    const prompt = await promptOf(task);

    expect(skillOf(prompt)).toBe('resolve-conflicts');
    expect(namedBranch(prompt)).toBe('ronin/issue-7');
    expect(PROMPT.resolutionOutput.exec(prompt)?.[1]?.trim()).toBe(outputPath);
  });
});

describe("the scripted claude reads ronin's live prompts", () => {
  it("write-spec: the skill and the spec's folder, on the first turn only", () => {
    const intro = introOf({
      repo: REPO,
      issue: { key: '#7', url: null, title: 'Descuento', body: 'Un descuento en el carrito.', comments: [] },
      appName: null,
      specDir: 'docs/specs/2026-12-16-descuento',
      base: 'main',
    });

    const first = turnText({ intro, key: 'k', messages: [{ author: 'ana', text: 'Que sea por cliente.', attachments: [] }], discarded: [] });
    const second = turnText({ key: 'k', messages: [{ author: 'ana', text: 'Con un tope.', attachments: [] }], discarded: [] });

    expect(skillOf(first)).toBe('write-spec');
    expect(specDirOf(first)).toBe('docs/specs/2026-12-16-descuento');
    expect(skillOf(second)).toBeNull();
  });

  it('present-pr: the skill and every file it lists', () => {
    const files = [
      { path: 'src/cart.ts', status: 'modified', additions: 3, deletions: 1 },
      { path: 'docs/uso del carrito.md', status: 'added', additions: 10, deletions: 0 },
    ];

    const text = presentText({ headSha: 'd'.repeat(40), cloneAt: null, files: files as Parameters<typeof presentText>[0]['files'], diff: '', resumed: false });

    expect(skillOf(text)).toBe('present-pr');
    expect(presentedPaths(text)).toEqual(['src/cart.ts', 'docs/uso del carrito.md']);
  });

  it('live-edit: the skill', () => {
    const change = { askedBy: 'ana', path: 'src/cart.ts', from: 3, to: 4, quote: 'total', request: 'Redondea el total.' } as unknown as StoredChange;

    const text = changeText(change, undefined, [], 'El asunto, en una frase corta.');

    expect(skillOf(text)).toBe('live-edit');
  });
});
