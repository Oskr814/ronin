import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { Part, PresentedFile, Presentation } from '@domains/presentations/parts.js';
import type { PresentationRow } from '@domains/presentations/store.js';
import type { AskedQuestion } from '@domains/presentations/questions.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { itemParam } from '../model.js';
import { hunksOf, type PrFile } from './diff.js';

// A PR presented by ronin (#479), as Archivos reads it and walks it: the
// PR's summary, then file by file in the walk's order, each file's summary
// and then every one of its parts.

export type { AskedQuestion, Part, PresentedFile, Presentation, PresentationRow };

export const presentationKey = (key: string) => ['item-presentation', key];

// While it's being made, read again every so often: the live stream says
// when it's done, this is for a dashboard without it.
const MAKING_MS = 5_000;

export interface PresentationRead {
  headSha: string;
  presentation: PresentationRow | null;
  // What's been asked about its parts, and the parts this person found convincing ("path#part").
  questions: AskedQuestion[];
  reviewed: string[];
}

export function usePresentation(key: string, shown: boolean) {
  return useQuery({
    queryKey: presentationKey(key),
    queryFn: () => ok(client.api.items[':id'].files.presentation.$get({ param: itemParam(key) })) as Promise<PresentationRead>,
    enabled: shown,
    staleTime: 30_000,
    refetchInterval: (q) => (making(q.state.data?.presentation) || q.state.data?.questions?.some((x) => x.status === 'pending') ? MAKING_MS : false),
  });
}

export const making = (p: PresentationRow | null | undefined) => p?.status === 'pending' || p?.status === 'running';

// Asks for the head's; `again`: made over, even if there's one.
export function useAskPresentation(key: string) {
  const qc = useQueryClient();
  return async (again = false) => {
    const { presentation } = (await ok(client.api.items[':id'].files.presentation.$post({ param: itemParam(key), json: { again } }))) as {
      presentation: PresentationRow;
    };
    qc.setQueryData<PresentationRead>(presentationKey(key), (old) => old && { ...old, presentation });
    return presentation;
  };
}

// A part as the server names it: its file and its place among the file's parts.
export const partId = (path: string, part: number) => `${path}#${part}`;

// Asking about a part, and "Me convence" on it, for the presentation shown.
export function usePartActions(key: string, headSha: string | undefined) {
  const qc = useQueryClient();
  const param = itemParam(key);
  const change = (fn: (old: PresentationRead) => PresentationRead) => qc.setQueryData<PresentationRead>(presentationKey(key), (old) => old && fn(old));
  return {
    async ask(path: string, part: number, question: string) {
      const { question: asked } = (await ok(
        client.api.items[':id'].files.presentation.questions.$post({ param, json: { headSha, path, part, question } }),
      )) as { question: AskedQuestion };
      change((old) => ({ ...old, questions: [...(old.questions ?? []), asked] }));
    },
    // Shown at once, and back if the server says no.
    async setReviewed(path: string, part: number, on: boolean) {
      const id = partId(path, part);
      const before = qc.getQueryData<PresentationRead>(presentationKey(key))?.reviewed ?? [];
      change((old) => ({ ...old, reviewed: on ? [...before.filter((x) => x !== id), id] : before.filter((x) => x !== id) }));
      try {
        const { reviewed } = (await ok(client.api.items[':id'].files.presentation.reviewed.$post({ param, json: { headSha, path, part, on } }))) as {
          reviewed: string[];
        };
        change((old) => ({ ...old, reviewed }));
      } catch (e) {
        change((old) => ({ ...old, reviewed: before }));
        throw e;
      }
    },
  };
}

// A question and ronin's answer as a comment of the person's review: the
// answer quoted, and nobody pinged again by it.
export function questionComment(question: string, answer: string, w: Words): string {
  const quiet = (s: string) => s.replace(/(^|[^\w`])@([A-Za-z0-9][\w-]*)/g, '$1`@$2`');
  return `${quiet(question.trim())}\n\n${quiet(answer.trim())
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')}\n> — ronin, en la presentación ${w.change.of}`;
}

// A stop of the walk: the PR's summary (file -1), a file's (part -1), or one of its parts.
export interface Stop {
  file: number;
  part: number;
}

export function stopsOf(p: Presentation): Stop[] {
  return [{ file: -1, part: -1 }, ...p.files.flatMap((f, i) => [{ file: i, part: -1 }, ...f.parts.map((_, k) => ({ file: i, part: k }))])];
}

// A line of the diff as the walk names it: its side and its number.
export const lineKey = (old: boolean, n: number) => `${old ? 'o' : 'n'}${n}`;

// The lines a part points at, with the removed lines of the changes whose
// added lines it explains: they're explained with them.
export function litLines(file: PrFile, part: Part): Set<string> {
  const lit = new Set<string>();
  const on = (old: boolean, n: number | undefined) => n !== undefined && old === Boolean(part.old) && n >= part.from && n <= part.to;
  for (const h of hunksOf(file)) {
    let block: string[] = [];
    let explained = false;
    const close = () => {
      if (explained) for (const k of block) lit.add(k);
      block = [];
      explained = false;
    };
    for (const l of h.lines) {
      if (l.t === 'eq') {
        close();
        if (on(Boolean(part.old), part.old ? l.o : l.n)) lit.add(lineKey(Boolean(part.old), (part.old ? l.o : l.n)!));
        continue;
      }
      const old = l.t === 'del';
      const n = old ? l.o! : l.n!;
      if (on(old, n)) {
        lit.add(lineKey(old, n));
        if (!old) explained = true;
      }
      if (old) block.push(lineKey(true, n));
    }
    close();
  }
  return lit;
}

// The lines no part explains, to mark them in the diff.
export function uncoveredLines(file: PresentedFile): Set<string> {
  const out = new Set<string>();
  for (const u of file.uncovered) for (let n = u.from; n <= u.to; n++) out.add(lineKey(Boolean(u.old), n));
  return out;
}

export const pct = (covered: number, lines: number) => (lines ? Math.floor((covered / lines) * 100) : 100);

// The names the tablero gives each kind of important part.
export const KIND_NAME: Record<string, string> = {
  decision: 'Decisión',
  alternative: 'Alternativa descartada',
  risk: 'Riesgo o caso borde',
  parameter: 'Parámetro',
  test: 'Cómo se prueba',
  untested: 'Falta probar',
};
