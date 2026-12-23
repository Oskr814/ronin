import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTask } from '@platform/agents/agent-task.js';
import type { TrackingIssue } from '@domains/model/types.js';

// A part starts with what the team asked in its chat before it (#1209).
const askedOfPart = vi.fn();
const ran: AgentTask[] = [];
vi.mock('@domains/chat/parts-talk.js', () => ({ askedOfPart: (...args: unknown[]) => askedOfPart(...args) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
// A part starts once what the one before left is out (#1220): nothing kept here.
vi.mock('./publish.js', () => ({ publishWork: async () => true }));
const plan = vi.hoisted(() => ({ same: true, stopped: vi.fn(async () => {}) }));
vi.mock('@domains/model/plan-parts.js', () => ({ startPart: async () => plan.same, partStopped: plan.stopped }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/agents/agent-task.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/agent-task.js')>()),
  runAgentTask: async (task: AgentTask) => void ran.push(task),
}));
vi.mock('@domains/develop/slices/prompts.js', () => ({
  sliceTask: () => ({ type: 'implement-slice', prepare: async () => ({ prompt: 'Implementa la parte.' }) }),
}));

const { startSlice } = await import('./assign.js');
const issue: TrackingIssue = { number: 14, title: 'Historial', url: '', direct: false, attempts: 0 };

describe('a part that starts', () => {
  beforeEach(() => {
    ran.length = 0;
  });

  it('takes what was asked in its chat before, as data', async () => {
    // Arrange
    askedOfPart.mockResolvedValue('luis-qa:\nQue respete el stock');

    // Act
    await startSlice(issue, 2, 'Exportar');
    const { prompt } = await ran[0]!.prepare();

    // Assert
    expect(askedOfPart).toHaveBeenCalledWith({}, 'northwind/shoppingcart', 'northwind/shoppingcart#14', 3);
    expect(prompt).toMatch(/^Implementa la parte\.[\s\S]*CHAT[\s\S]*Que respete el stock/);
    expect(ran[0]!.onReport).toBeTypeOf('function');
  });

  it("doesn't start when the plan changed and that number is another part's (#1241)", async () => {
    // Arrange
    plan.same = false;

    // Act
    await startSlice(issue, 2, 'Exportar');
    plan.same = true;

    // Assert
    expect(ran).toEqual([]);
  });

  it('starts the same when nothing was asked, or it could not be read', async () => {
    // Arrange
    askedOfPart.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('sin base'));

    // Act
    await startSlice(issue, 2, 'Exportar');
    await startSlice(issue, 2, 'Exportar');

    // Assert
    expect(await Promise.all(ran.map(async (t) => (await t.prepare()).prompt))).toEqual(['Implementa la parte.', 'Implementa la parte.']);
  });
});
