import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import { log } from '@platform/logger.js';
import type { GithubRead } from './github.js';
import type { ItemDetail } from './types.js';

// How often what the dashboard shows is read whole again (#1293). The
// periodic queries (jobs/watch/) say what changed, and that's read then: a
// whole read is only the reconciliation, for what they didn't see. Without
// them (RONIN_PROBE=0), every minute as before.
//
// What a reconciliation brings that nobody had said goes to the log: it's
// how to tell whether the queries miss something.

export const RECONCILE_MS = 10 * 60_000;

export const reconcileMs = (): number => (install().probe ? RECONCILE_MS : config.dashboard.githubTtlSeconds * 1000);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// The fields that differ, by name.
function fieldsOf(before: object | undefined, after: object | undefined): string[] {
  const [a, b] = [before ?? {}, after ?? {}] as [Record<string, unknown>, Record<string, unknown>];

  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !same(a[key], b[key])).sort();
}

type Numbered = { number: number };

function listDiff(what: string, before: Numbered[], after: Numbered[]): string[] {
  const [was, is] = [new Map(before.map((x) => [x.number, x])), new Map(after.map((x) => [x.number, x]))];

  return [...new Set([...was.keys(), ...is.keys()])]
    .sort((a, b) => a - b)
    .flatMap((n) => {
      if (!is.has(n)) return [`${what} #${n} ya no está abierto`];
      if (!was.has(n)) return [`${what} #${n} nuevo`];
      const fields = fieldsOf(was.get(n), is.get(n));
      return fields.length ? [`${what} #${n}: ${fields.join(', ')}`] : [];
    });
}

export function repoDiff(before: GithubRead, after: GithubRead): string[] {
  return [...listDiff('pull request', before.prs, after.prs), ...listDiff('issue', before.openIssues, after.openIssues)];
}

export function detailDiff(before: ItemDetail, after: ItemDetail): string[] {
  return (['issue', 'pr'] as const).flatMap((half) => {
    const fields = fieldsOf(before[half], after[half]);
    return fields.length ? [`${half === 'pr' ? 'pull request' : 'issue'}: ${fields.join(', ')}`] : [];
  });
}

const SHOWN = 10;

export function sayMissed(what: string, missed: string[]): void {
  if (!missed.length) return;

  const more = missed.length > SHOWN ? ` y ${missed.length - SHOWN} más` : '';
  log.info(`tablero: la lectura completa de ${what} trajo algo que las consultas periódicas no vieron: ${missed.slice(0, SHOWN).join('; ')}${more}`);
}
