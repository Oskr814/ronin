import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import type { FollowUp } from '../findings/store.js';
import type { StoredFinding } from '../findings/types.js';
import { jsonOf, parseLight } from './light.js';
import type { Presentation } from './types.js';

// What the companion answers when asked to analyze only the new commits of
// a PR (#1149, part 4): the findings that were there it closes as fixed or
// says still hold, and the new ones, checked as the light presentation's.
// An id it doesn't know, or of a finding already resolved, is dropped:
// a resolved one doesn't come back.

const MAX = { title: 120, text: 1200, snippet: 300 };

const said = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);

const list = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)) : [];

// Of each, its id, given bare or as { id }.
const idOf = (x: unknown) => (typeof x === 'string' ? x : typeof x === 'object' && x !== null ? (x as { id?: unknown }).id : undefined);

export function parseFollowUp(reply: string, files: ChangedFile[], known: StoredFinding[]): { made: Presentation; said: FollowUp } {
  const parsed = jsonOf(reply);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('el resultado no es un objeto JSON');

  const r = parsed as Record<string, unknown>;
  const open = new Set(known.filter((f) => f.status === 'open' || f.status === 'stale').map((f) => f.id));
  const dropped: string[] = [];
  const mine = (id: unknown): id is string => {
    if (typeof id === 'string' && open.has(id)) return true;

    dropped.push(`hallazgo "${String(id)}": no es uno abierto de este pull request`);

    return false;
  };

  const fixed = (Array.isArray(r.fixed) ? r.fixed : []).map(idOf).filter(mine);
  const still: FollowUp['still'] = [];
  for (const x of list(r.still)) {
    if (!mine(x.id) || fixed.includes(x.id)) continue;

    const from = Number(x.from);
    const to = x.to === undefined ? from : Number(x.to);
    const lines = Number.isInteger(from) && from > 0 && Number.isInteger(to) && to >= from ? { from, to } : {};
    const snippet = said(x.snippet, MAX.snippet);
    const title = said(x.title, MAX.title);
    const text = said(x.text, MAX.text);
    still.push({ id: x.id, ...lines, ...(snippet ? { snippet } : {}), ...(title ? { title } : {}), ...(text ? { text } : {}) });
  }

  // The new ones: on lines after, the numbers of the head (the old side of
  // this diff is the commit before, not the PR's base).
  const findings = list(r.findings).filter((f) => {
    if (f.old !== true) return true;

    dropped.push(`hallazgo "${String(f.title ?? '')}": va sobre una línea de antes`);

    return false;
  });
  const made = parseLight(JSON.stringify({ findings }), files);

  return { made: { ...made, files: [], dropped: [...dropped, ...made.dropped] }, said: { fixed, still } };
}

// How many of a PR's commits (the oldest first) came after `since`: null
// if it isn't among them any more (a force push), and the PR is read whole.
export function commitsAfter(commits: Array<{ sha: string }>, since: string): number | null {
  const at = commits.findIndex((c) => c.sha === since);

  return at < 0 ? null : commits.length - 1 - at;
}
