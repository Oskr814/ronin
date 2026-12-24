import './env.js';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { EVALS_DIR, loadCases } from './cases.js';
import { renderSummary, resultsOf, summaryFile, type Summary } from './report.js';
import { runCase, type EvalRun } from './run.js';

// pnpm evals (#1341): the fixed cases with the real agent, to run before and
// after changing a skill, a prompt or the model. It spends the quota of the
// Claude account it runs with.
//
//   pnpm evals [--case <name> …] [--runs <n>] [--model <model>] [--effort <effort>] [--compare <summary.json>] [--list]

const USAGE = 'Uso: pnpm evals [--case <nombre>]… [--runs <veces>] [--model <modelo>] [--effort <esfuerzo>] [--compare <summary.json>] [--list]';

async function hashOf(...dirs: string[]): Promise<string> {
  const hash = createHash('sha256');
  for (const dir of dirs) {
    const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
    for (const file of files.sort()) hash.update(`${relative(dir, file)}\0`).update(await readFile(file));
  }

  return hash.digest('hex').slice(0, 12);
}

const git = async (args: string[]) => (await host().exec('git', args)).stdout.trim();

function options() {
  const { values } = parseArgs({
    options: {
      case: { type: 'string', multiple: true },
      runs: { type: 'string', default: '3' },
      model: { type: 'string' },
      effort: { type: 'string' },
      compare: { type: 'string' },
      list: { type: 'boolean' },
    },
  });
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs es un número entero, desde 1');

  return { ...values, runs };
}

async function main(): Promise<number> {
  const opts = options();
  const cases = await loadCases(opts.case);
  if (opts.list) {
    for (const c of cases) console.log(`${c.name}: ${c.about}`);

    return 0;
  }

  // Read before spending any quota.
  const before = opts.compare ? summaryFile.parse(JSON.parse(await readFile(opts.compare, 'utf8'))) : undefined;
  const settings = { model: opts.model ?? agentModelFor('fix-issue'), effort: opts.effort ?? agentEffortFor('fix-issue') };
  const at = new Date().toISOString();
  const outDir = resolve('logs/evals', at.replace(/[:.]/g, '-'));
  const about: Omit<Summary, 'results'> = {
    at,
    ...settings,
    commit: await git(['rev-parse', 'HEAD']),
    dirty: (await git(['status', '--porcelain'])) !== '',
    skill: await hashOf(resolve('plugin/skills/implement')),
    cases: await hashOf(EVALS_DIR),
  };
  await mkdir(outDir, { recursive: true });
  console.log(`${cases.length} caso(s), ${opts.runs} vez/veces cada uno, con ${settings.model} (${settings.effort})\n`);

  const runs: EvalRun[] = [];
  passes: for (let attempt = 1; attempt <= opts.runs; attempt++) {
    for (const c of cases) {
      const run = await runCase(c, attempt, settings, join(outDir, `${c.name}-${attempt}`));
      runs.push(run);
      const said = { pass: 'bien', fail: 'mal', none: `sin resultado: ${run.why}` }[run.result];
      console.log(`${c.name} (${attempt} de ${opts.runs}): ${said}`);
      if (run.stop) break passes;
    }
  }

  const summary: Summary = {
    ...about,
    results: resultsOf(
      cases.map((c) => c.name),
      runs,
    ),
  };
  await writeFile(join(outDir, 'runs.json'), JSON.stringify(runs, null, 2));
  await writeFile(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(`\n${renderSummary(summary, before)}\n\nDetalle: ${relative(process.cwd(), outDir)}`);

  // A low score isn't an error of the command; cases left without trying are.
  const complete = runs.length === cases.length * opts.runs && runs.every((r) => r.result !== 'none');
  if (!complete) console.error('\nFaltaron corridas: este resultado no sirve como línea base.');

  return complete ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`${(error as Error).message}\n${USAGE}`);
  process.exitCode = 1;
}
