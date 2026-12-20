import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import type { StoredFinding } from '@domains/review/findings/types.js';
import { commitsAfter, parseFollowUp } from '../follow-up.js';

const FILES = [
  {
    path: 'src/cart.ts',
    status: 'modified',
    additions: 3,
    deletions: 0,
    patch: '@@ -1,2 +1,5 @@\n const total = 0;\n+if (cupon) aplicar();\n+if (fecha < hoy) vencer();\n+log(total);\n return total;',
  },
] as ChangedFile[];

const known = (id: string, status: StoredFinding['status']) => ({ id, status, kind: 'bug' }) as StoredFinding;
const KNOWN = [known('f1', 'open'), known('f2', 'stale'), known('f3', 'resolved'), known('f4', 'fixed')];

describe('what the companion says of the new commits', () => {
  it('closes and keeps only open or stale findings of the PR', () => {
    const reply = JSON.stringify({
      fixed: ['f1', { id: 'f3' }, 'otro'],
      still: [{ id: 'f2', from: 3, snippet: 'fecha', text: 'Compara con la hora local.' }, { id: 'f4' }, { id: 'f1' }],
      findings: [],
    });

    const { said, made } = parseFollowUp(reply, FILES, KNOWN);

    expect(said).toEqual({ fixed: ['f1'], still: [{ id: 'f2', from: 3, to: 3, snippet: 'fecha', text: 'Compara con la hora local.' }] });
    expect(made.dropped).toHaveLength(3);
  });

  it('reads the new ones as an analysis does, without those on a line before', () => {
    const reply = `\`\`\`json\n${JSON.stringify({
      findings: [
        { path: 'src/cart.ts', from: 4, kind: 'shortcut', title: 'El log', text: 'Sobra.' },
        { path: 'src/cart.ts', from: 1, old: true, kind: 'bug', title: 'Lo borrado', text: 'Faltaba.' },
        { path: 'src/cart.ts', from: 3, snippet: 'vencer()', kind: 'bug', title: 'El vencimiento', text: 'Vence antes de hora.' },
      ],
    })}\n\`\`\``;

    const { made, said } = parseFollowUp(reply, FILES, KNOWN);

    expect(made.findings.map((f) => [f.title, f.from])).toEqual([
      ['El vencimiento', 3],
      ['El log', 4],
    ]);
    expect(said).toEqual({ fixed: [], still: [] });
  });

  it('refuses a reply that is not an object', () => {
    const read = () => parseFollowUp('[1, 2]', FILES, KNOWN);

    expect(read).toThrow('objeto JSON');
  });
});

describe('the commits after the last analysis', () => {
  it('counts the ones after its head, and none if its head is gone', () => {
    const commits = [{ sha: 'aaa' }, { sha: 'bbb' }, { sha: 'ccc' }];

    const counted = [commitsAfter(commits, 'aaa'), commitsAfter(commits, 'ccc'), commitsAfter(commits, 'zzz')];

    expect(counted).toEqual([2, 0, null]);
  });
});
