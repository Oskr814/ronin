import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import type { PrFile } from '../diff.js';
import type { FindingAnswer, FindingKind, StoredFinding } from '@domains/review/findings/types.js';
import { FINDING_NAMES } from '@ui/components/conversation/ref-label.js';

// A PR's findings in Archivos (#1149, part 2): read from the API, placed on
// the head's diff, each underlined on its piece of code; resolved or opened
// again by the person. The bus says when they change (`findings`).

export type Finding = StoredFinding;
export type { FindingKind };

export const findingsKey = (key: string) => ['item-findings', key];

export interface FindingsRead {
  headSha: string | null;
  findings: Finding[];
  // The answers of the chat that marked the code (part 5), the last one first.
  answers?: FindingAnswer[];
}

export function useFindings(key: string, on: boolean) {
  return useQuery({
    queryKey: findingsKey(key),
    queryFn: () => ok(client.api.items[':id'].files.findings.$get({ param: itemParam(key) })) as Promise<FindingsRead>,
    enabled: on,
    staleTime: 30_000,
  });
}

// Resolving one, or opening it again: shown at once, undone if the API says no.
export function useFindingToggle(key: string) {
  const qc = useQueryClient();

  return async (f: Finding, resolve: boolean, by: string) => {
    const before = qc.getQueryData<FindingsRead>(findingsKey(key));
    await qc.cancelQueries({ queryKey: findingsKey(key) });
    const changed: Finding = resolve ? { ...f, status: 'resolved', resolvedBy: by } : { ...f, status: 'open', resolvedBy: null, fixedSha: null };
    if (before) qc.setQueryData<FindingsRead>(findingsKey(key), { ...before, findings: before.findings.map((x) => (x.id === f.id ? changed : x)) });

    try {
      const param = { id: itemParam(key).id, fid: f.id, what: resolve ? 'resolve' : 'reopen' };
      await ok(client.api.items[':id'].files.findings[':fid'][':what{resolve|reopen}'].$post({ param }));
    } catch (e) {
      if (before) qc.setQueryData(findingsKey(key), before);
      throw e;
    }
  };
}

// What each kind is called, as the chat's chips say it too, and the order of gravity (the API's FINDING_KINDS).
export const KIND_NAME = FINDING_NAMES as Record<FindingKind, string>;
const GRAVITY: FindingKind[] = ['bug', 'risk', 'behavior', 'decision', 'assumption', 'shortcut', 'covered'];

// Still to look at: open, or stale (its line changed). A «covered» mark is never pending.
export const isPending = (f: Finding) => f.kind !== 'covered' && (f.status === 'open' || f.status === 'stale');
export const isDone = (f: Finding) => f.status === 'resolved' || f.status === 'fixed';

// The findings (not the «covered» marks) in the diff's order: by the files as
// Archivos shows them, then by line. Those of a file not in the diff go last.
export function inDiffOrder(findings: Finding[], files: PrFile[]): Finding[] {
  const at = new Map(files.map((f, i) => [f.path, i]));
  const index = (f: Finding) => at.get(f.path) ?? files.length;

  return findings.filter((f) => f.kind !== 'covered').sort((a, b) => index(a) - index(b) || a.lineFrom - b.lineFrom || gravity(a) - gravity(b));
}

const gravity = (f: Finding) => GRAVITY.indexOf(f.kind);

// The findings of each file.
export function byFile(findings: Finding[]): Map<string, Finding[]> {
  const out = new Map<string, Finding[]>();
  for (const f of findings) out.set(f.path, [...(out.get(f.path) ?? []), f]);

  return out;
}

// Each file's still to resolve: how many, and the gravest kind (the color of its count in the tree).
export function pendingByFile(perFile: Map<string, Finding[]>): Map<string, { n: number; kind: FindingKind }> {
  const out = new Map<string, { n: number; kind: FindingKind }>();
  for (const [path, list] of perFile) {
    const left = list.filter(isPending);
    if (left.length) out.set(path, { n: left.length, kind: gravest(left)! });
  }

  return out;
}

// The gravest kind of a list.
export const gravest = (findings: Finding[]): FindingKind | null =>
  findings.map((f) => f.kind).sort((a, b) => GRAVITY.indexOf(a) - GRAVITY.indexOf(b))[0] ?? null;

// «1 hallazgo sin resolver», «3 hallazgos sin resolver».
export const unresolved = (n: number) => `${n} ${n === 1 ? 'hallazgo sin resolver' : 'hallazgos sin resolver'}`;
