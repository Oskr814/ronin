import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeReply, presentText } from '../../src/domains/review/companion/prompts.js';
import { parseLight } from '../../src/domains/review/present/light.js';
import { introOf, readAnswer } from '../../src/domains/spec/turn.js';
import type { ChangedFile } from '../../src/platform/integrations/contract/code-content.js';
import { LIVE_SKILLS, type LiveTurn } from '../../src/platform/integrations/claude/simulator/scripted/live.js';
import { loadScript } from '../../src/platform/integrations/claude/simulator/scripted/script.js';

// What the scripted claude of the demo (#1018) answers in a live
// conversation is read by ronin's own parsers, from ronin's own prompts.
// Here and not next to it: platform/ may not import the domains.

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ronin-scripted-live-out-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

// The files each turn writes.
let written: string[];

function play(skill: string, text: string): Promise<string> {
  written = [];
  const write = (path: string) => void written.push(path);
  const turn: LiveTurn = { cwd: dir, text, sessionId: 'sesion-de-prueba', script: loadScript()[skill]!, write, pause: async () => {} };

  return LIVE_SKILLS[skill]!(turn);
}

const FILES: ChangedFile[] = [
  {
    path: 'src/carrito/resumen.ts',
    status: 'modified',
    additions: 2,
    deletions: 1,
    patch: '@@ -1,2 +1,3 @@\n export const a = 1;\n-export const b = 2;\n+export const b = 3;\n+export const c = 4;',
  },
  { path: 'docs/carrito.md', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+# Carrito' },
];

describe('the live answers of the scripted claude', () => {
  it('presents a pull request in a JSON that the presentation parser takes whole', async () => {
    const prompt = presentText({ headSha: 'abc1234def', cloneAt: 'abc1234def', files: FILES, diff: '(el diff)', resumed: false });

    const reply = await play('present-pr', prompt);

    const presented = parseLight(reply, FILES);
    expect(presented.dropped).toEqual([]);
    expect(presented.summary.length).toBeGreaterThan(0);
    expect(presented.files.map((f) => [f.path, f.category])).toEqual([
      ['src/carrito/resumen.ts', 'logic'],
      ['docs/carrito.md', 'docs'],
    ]);
  });

  it('answers each turn of the spec with the block the spec conversation reads', async () => {
    const intro = introOf({
      repo: 'northwind/shoppingcart',
      issue: { key: '#7', title: 'Descuento en el carrito', body: 'Mostrar el descuento.', url: null, comments: [] },
      appName: null,
      specDir: 'docs/specs/descuento',
      branch: 'ronin/spec-7',
      base: 'main',
    });

    const reply = await play('write-spec', intro);

    const answer = readAnswer(reply);
    expect(written).toEqual([join(dir, 'docs/specs/descuento/spec.md')]);
    expect(answer.text).not.toContain('ronin:turn');
    expect(answer.changed).toEqual([{ file: 'spec.md', section: expect.any(String) }]);
    expect(answer.suggestions.filter((s) => s.recommended)).toHaveLength(1);
  });

  it('ends a live edit with the subject of its commit', async () => {
    const reply = await play('live-edit', 'Usa la skill ronin:live-edit. Cambio que pide persona.');

    const { text, subject } = changeReply(reply);

    expect(text).not.toContain('Commit:');
    expect(subject).toBe('El resumen del carrito dice cuánto se ahorra');
  });
});
