import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProposalRequest } from '../types.js';

const root = vi.hoisted(() => ({ dir: '' }));
const asked: Array<Record<string, any>> = [];
const answers: string[] = [];
let repo: Record<string, unknown> = { productRepo: 'northwind/shoppingcart' };
let level = { asked: 'medium', model: 'sonnet', effort: 'high', level: 'fast' as string | null };
let models: Array<{ value: string; efforts: string[] }> = [];

vi.mock('@platform/config/config.js', () => ({
  config: {
    version: 'v2026.12.25-6',
    githubApiUrl: 'https://api.github.com',
    get reportSourceDir() {
      return root.dir;
    },
  },
}));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => repo,
  withActiveRepo: async (entry: Record<string, unknown>, fn: () => Promise<unknown>) => {
    repo = entry;
    return fn();
  },
}));
vi.mock('@platform/quotas/gate.js', () => ({ requireAgentQuota: async () => {} }));
vi.mock('@platform/agents/run-model.js', () => ({ runModelFor: async () => level }));
vi.mock('@platform/agents/repo-agent.js', () => ({ repoAccount: () => ({ kind: 'claude', account: 'a' }) }));
vi.mock('@platform/agents/agent-models.js', () => ({ agentModelsOf: async () => ({ models }) }));
vi.mock('@platform/agents/aside.js', () => ({
  askAside: async (task: Record<string, unknown>) => {
    asked.push({ ...task, repo: repo.productRepo });
    return answers.shift()!;
  },
}));
const { parseProposal, propose } = await import('../propose.js');

root.dir = mkdtempSync(join(tmpdir(), 'report-source-'));
const file = (path: string, text: string) => {
  const full = join(root.dir, 'v2026.12.25-6', path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, text);
};
file('src/apps/api/routes.ts', "const missing = 'no existe';");
file('src/apps/api/routes.test.ts', 'a test');
file('src/ui/Card.tsx', 'the card');
file('.env', 'SECRET=1');
afterAll(() => rmSync(root.dir, { recursive: true, force: true }));

const request = (more: Partial<ProposalRequest> = {}): ProposalRequest => ({ text: 'El chat dice «no existe»', page: 'item', change: null, ...more });
const proposal = { title: 'El chat dice «no existe»', steps: '1. Abrir un issue', cause: 'Parece que falta la ruta (src/apps/api/routes.ts)' };

beforeEach(() => {
  asked.length = 0;
  answers.length = 0;
  repo = { productRepo: 'northwind/shoppingcart' };
  level = { asked: 'medium', model: 'sonnet', effort: 'high', level: 'fast' };
  models = [{ value: 'sonnet', efforts: ['low', 'high'] }];
});

describe('propose', () => {
  it('asks which files to read and completes the issue from them, without tools and at low effort', async () => {
    answers.push('Estos:\n["src/apps/api/routes.ts", "../../.env", ".env", "src/no-existe.ts"]', `\`\`\`json\n${JSON.stringify(proposal)}\n\`\`\``);

    const out = await propose(request());

    expect(out).toEqual(proposal);
    expect(asked.map((a) => [a.tools, a.effort, a.model, a.repo])).toEqual([
      ['none', 'low', 'medium', 'Oskr814/ronin'],
      ['none', 'low', 'medium', 'Oskr814/ronin'],
    ]);
    expect(asked[0]!.prompt).toContain('Archivos donde está escrito lo que cita:\nsrc/apps/api/routes.ts');
    expect(asked[0]!.prompt).not.toContain('routes.test.ts');
    expect(asked[1]!.prompt).toContain("const missing = 'no existe';");
    expect(asked[1]!.prompt).not.toContain('SECRET');
    expect(asked[1]!.maxDurationMs).toBeLessThanOrEqual(55_000);
  });

  it('changes what the card says without reading the code again', async () => {
    answers.push(JSON.stringify(proposal));

    await propose(request({ change: { draft: { ...proposal, what: 'No carga', logs: '' }, ask: 'agrega que pasa en Firefox' } }));

    expect(asked).toHaveLength(1);
    expect(asked[0]!.prompt).toContain('agrega que pasa en Firefox');
  });

  it('leaves the effort to a model that has no low, and to a level chosen for it', async () => {
    models = [{ value: 'sonnet', efforts: [] }];
    answers.push(JSON.stringify(proposal), JSON.stringify(proposal));
    const change = { draft: { ...proposal, what: '', logs: '' }, ask: 'x' };

    await propose(request({ change }));
    level = { ...level, level: 'advanced' };
    await propose(request({ change }));

    expect(asked.map((a) => a.effort)).toEqual([undefined, 'high']);
  });

  it('takes an answer without a cause, and refuses one that is not an issue', () => {
    expect(parseProposal('{"title":"a","steps":"1. b"}').cause).toBe('');
    expect(() => parseProposal('No sé')).toThrow('el agente no respondió con JSON');
    expect(() => parseProposal('{"title":"","steps":"b"}')).toThrow();
  });
});
