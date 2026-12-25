import { z } from 'zod';
import type { EvalRun } from './run.js';

// What a whole pass of the cases leaves, and how it reads next to another.

const caseResult = z.object({
  case: z.string(),
  passed: z.number(),
  // Without the runs that couldn't be tried.
  tried: z.number(),
  medianMs: z.number().nullable(),
  medianOutputTokens: z.number().nullable(),
  // Each check that failed, and in how many runs.
  failed: z.record(z.string(), z.number()),
});

export const summaryFile = z.object({
  at: z.string(),
  model: z.string(),
  effort: z.string(),
  // The commit of ronin, and whether it had changes on top.
  commit: z.string(),
  dirty: z.boolean(),
  // What the skill, the toy repository and the cases said.
  skill: z.string(),
  cases: z.string(),
  results: z.array(caseResult),
});

export type Summary = z.infer<typeof summaryFile>;
type CaseResult = z.infer<typeof caseResult>;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);

  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
}

export function resultsOf(names: string[], runs: EvalRun[]): CaseResult[] {
  return names.map((name) => {
    const tried = runs.filter((r) => r.case === name && r.result !== 'none');
    const failed: Record<string, number> = {};
    for (const c of tried.flatMap((r) => r.checks)) if (!c.ok) failed[c.name] = (failed[c.name] ?? 0) + 1;

    return {
      case: name,
      passed: tried.filter((r) => r.result === 'pass').length,
      tried: tried.length,
      medianMs: median(tried.map((r) => r.durationMs)),
      medianOutputTokens: median(tried.flatMap((r) => r.stats.outputTokens ?? [])),
      failed,
    };
  });
}

const rate = (r: { passed: number; tried: number }) => (r.tried ? `${r.passed} de ${r.tried}` : 'sin resultado');
const minutes = (ms: number | null) => (ms === null ? '—' : `${(ms / 60_000).toFixed(1)} min`);
const tokens = (n: number | null) => (n === null ? '—' : `${Math.round(n)} tokens`);

function total(results: CaseResult[]): { passed: number; tried: number } {
  return results.reduce((sum, r) => ({ passed: sum.passed + r.passed, tried: sum.tried + r.tried }), { passed: 0, tried: 0 });
}

export function renderSummary(summary: Summary, before?: Summary): string {
  const old = new Map((before?.results ?? []).map((r) => [r.case, r]));
  const width = Math.max(...summary.results.map((r) => r.case.length));
  const rows = summary.results.flatMap((r) => {
    const was = old.get(r.case);
    const against = before ? `  antes: ${was ? rate(was) : 'no estaba'}` : '';
    const why = Object.entries(r.failed).map(([name, times]) => `    ✗ ${name} (${times})`);

    return [`${r.case.padEnd(width)}  ${rate(r)}  ${minutes(r.medianMs)}  ${tokens(r.medianOutputTokens)} de salida${against}`, ...why];
  });

  // Only the cases both have: one that was added or left out isn't an improvement.
  const shared = summary.results.filter((r) => old.has(r.case));
  const both = before ? [`En los casos que comparten: ${rate(total(shared))}, antes ${rate(total(shared.map((r) => old.get(r.case)!)))}`] : [];

  return [...rows, '', `Total: ${rate(total(summary.results))}`, ...both, ...(before ? differences(summary, before) : [])].join('\n');
}

// What changed between the two besides ronin, which the comparison has to say.
export function differences(now: Summary, before: Summary): string[] {
  const notes: string[] = [];
  if (now.model !== before.model || now.effort !== before.effort) notes.push(`Modelo: ${now.model} (${now.effort}), antes ${before.model} (${before.effort})`);
  if (now.skill !== before.skill) notes.push('La skill cambió entre una y otra.');
  if (now.cases !== before.cases) notes.push('Los casos cambiaron entre una y otra: los números no son comparables del todo.');

  return notes;
}
