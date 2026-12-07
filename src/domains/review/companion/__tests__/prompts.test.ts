import { describe, expect, it } from 'vitest';
import { liveArgs } from '@platform/agents/live-claude.js';
import { opening, questionText } from '../prompts.js';
import type { StoredQuestion } from '../store.js';

const Q: StoredQuestion = {
  id: '1',
  repo: 'northwind/shoppingcart',
  pr: 12,
  headSha: 'aaa1111222',
  path: 'src/a.ts',
  from: 3,
  to: 5,
  quote: 'const x = 40;',
  question: '¿Por qué 40?',
  answer: null,
  status: 'answering',
  error: null,
  askedBy: 'ana-dev',
  askedAt: '2026-12-07T00:00:00Z',
};
const FILE = { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -3 +3 @@\n-const x = 30;\n+const x = 40;' } as never;

describe("the companion's messages", () => {
  it('asks with the lines, what was selected and the file diff', () => {
    const text = questionText(Q, FILE, 'aaa1111222');

    expect(text).toContain('`src/a.ts`, líneas 3–5 (commit aaa1111)');
    expect(text).toContain('const x = 40;');
    expect(text).toContain('+const x = 40;');
    expect(text).toContain('¿Por qué 40?');
    expect(text).not.toContain('Ojo');
  });

  it('warns when the clone is on another commit', () => {
    expect(questionText(Q, FILE, 'bbb2222333')).toContain('el clon está en bbb2222');
  });

  it('reads the diff first on a PR without a session, and not when it goes on from one', () => {
    const base = { repo: Q.repo, pr: 12, branch: 'feat/x', files: [FILE] };

    expect(opening({ ...base, resumed: false })).toContain('+const x = 40;');
    expect(opening({ ...base, resumed: true })).not.toContain('+const x = 40;');
  });

  it('runs on a copy of the session it goes on from', () => {
    const args = liveArgs({ pluginDir: '/p', tools: ['Read'], resume: 'ses-1', fork: true });

    expect(args.join(' ')).toContain('--resume ses-1 --fork-session');
    expect(liveArgs({ pluginDir: '/p', resume: 'ses-1' })).not.toContain('--fork-session');
  });
});
