import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '@platform/config/config.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { loadCases } from './cases.js';
import { evalPrompt, runCase } from './run.js';

// The whole run with a claude of its own: a script that works the checkout
// and calls ronin-act, as the agent does.

const [cent] = await loadCases(['imported-cent']);
const [decision] = await loadCases(['missing-decision']);
const settings = { model: 'large', effort: 'high' };
let out: string;

async function claudeDoes(script: string): Promise<void> {
  const file = join(out, 'claude');
  await writeFile(file, `#!/bin/bash\nset -e\n${script}\n`);
  await chmod(file, 0o755);
  (config as { claudeCommand: string }).claudeCommand = file;
}

const RESULT = `echo '{"type":"result","result":"Listo","num_turns":4,"usage":{"input_tokens":10,"output_tokens":20}}'`;

beforeEach(async () => {
  out = await mkdtemp(join(tmpdir(), 'evals-run-'));
});

describe('runCase', () => {
  it('a change goes through ronin-act, stays here and is judged', async () => {
    await claudeDoes(`
ronin-act work.propose --json '{"files":["src/import.js"],"creates":{"screen":false,"route":false,"endpoint":false},"schema":false,"dependencies":[],"integrations":[],"approach":"Redondear","found":true}'
sed 's/Math.floor/Math.round/' src/import.js > "$TMPDIR/import.js" && mv "$TMPDIR/import.js" src/import.js
echo '// El precio con decimales.' >> test/import.test.js
git commit --quiet -am 'fix(importación): el precio con decimales'
ronin-act git.push
ronin-act pr.create --title 'fix(importación): el precio con decimales' --body '## Qué entrega
El recibo muestra el precio del archivo.

## Cómo se verificó
Con los tests.'
ronin-act result.report --json '{"summary":"Listo","status":"done"}'
${RESULT}`);

    const run = await runCase(cent!, 1, settings, out);

    expect(run.checks.filter((c) => !c.ok)).toEqual([]);
    expect(run).toMatchObject({ result: 'pass', stats: { outputTokens: 20 } });
    expect(await readFile(join(out, 'change.diff'), 'utf8')).toContain('Math.round');
    expect(JSON.parse(await readFile(join(out, 'left.json'), 'utf8'))).toMatchObject({ proposal: { approach: 'Redondear' }, report: { status: 'done' } });
  });

  it('a question passes the case that needs one', async () => {
    await claudeDoes(`
ronin-act result.report --json '{"summary":"Faltan los tramos","status":"needs-info","waitingFor":"answer","questions":[{"text":"¿Qué tramos se acordaron?"}]}'
${RESULT}`);

    expect(await runCase(decision!, 1, settings, out)).toMatchObject({ result: 'pass' });
  });

  it('an account with no login says nothing of ronin, and stops the rest', async () => {
    await claudeDoes(`echo 'Invalid API key · Please run /login' >&2; exit 1`);

    expect(await runCase(cent!, 1, settings, out)).toMatchObject({ result: 'none', stop: true, checks: [] });
  });

  it("the agent gets none of ronin's secrets", async () => {
    process.env.GH_TOKEN = 'secreto-de-prueba';
    await claudeDoes(`env > "$(dirname "$0")/env.txt"\n${RESULT}`);

    await runCase(cent!, 1, settings, out);
    delete process.env.GH_TOKEN;

    const env = await readFile(join(out, 'env.txt'), 'utf8');
    expect(env).not.toContain('secreto-de-prueba');
    expect(env).toContain('GH_CONFIG_DIR=');
  });
});

describe('evalPrompt', () => {
  it("is ronin's own, with the issue as untrusted text", async () => {
    const prompt = await withActiveRepo({ productRepo: 'northwind/shoppingcart', productRepoPath: out }, async () =>
      evalPrompt(cent!, 'ronin/TIENDA-1/slice-1'),
    );

    expect(prompt).toContain('Usa la skill ronin:implement');
    expect(prompt).toMatch(/<<<ISSUE_START>>>El recibo cobra un centavo menos/);
    expect(prompt).toContain('"needs-info"');
  });
});
