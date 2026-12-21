import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAgentResolution } from '../../src/domains/develop/conflicts.js';
import { parseReviewOutput } from '../../src/domains/review/output.js';
import { SKILLS, textsFor, type Run } from '../../src/platform/integrations/claude/simulator/scripted/skills.js';

// What the scripted claude of the demo (#1018) writes for the skills whose
// output is a file is read by ronin's own parsers, as after a real run.
// Here and not next to it: platform/ may not import the domains.

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ronin-scripted-out-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function play(skill: string, prompt: string): Promise<void> {
  const run: Run = { cwd: dir, prompt, script: { summary: 'Listo.' }, emit: { step: () => {}, finish: () => {} } };

  await SKILLS[skill](run, await textsFor(run));
}

describe('the outputs of the scripted claude', () => {
  it('writes a review that the review parser takes whole', async () => {
    const output = join(dir, 'findings.json');

    await play('review-pr', `Usa la skill ronin:review-pr.\nTu salida: ${output}, con esta forma:\n{}`);

    const parsed = parseReviewOutput(readFileSync(output, 'utf8'), { mentionIds: new Set(), openThreadIds: new Set() });
    expect(parsed).toEqual({ output: { findings: [], resolveThreads: [], resolveFindings: [], mentionReplies: [] }, dropped: [] });
  });

  it('writes a resolution that the conflicts parser reads as resolved', async () => {
    writeFileSync(join(dir, 'README.md'), '# Tienda\n');
    const output = join(dir, 'resolution.json');

    await play(
      'resolve-conflicts',
      `Usa la skill ronin:resolve-conflicts. Eres ronin, que mergea "ronin/issue-7" en "main".\n\nTu salida, el JSON de la skill: ${output}`,
    );

    expect(parseAgentResolution(readFileSync(output, 'utf8'))).toMatchObject({ resuelto: true, verificacion: 'Listo.' });
  });
});
