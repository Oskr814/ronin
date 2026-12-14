import type { PrChange, PrQuestion } from '@domains/review/companion/types.js';

// What was asked of ronin in a PR's Archivos (#960): each question and each
// change asked on lines (or from the chat over the preview), with what
// became of it. The tree counts them by file, the toolbar's «ronin · N»
// lists them, and each one is a thread on its lines.

export interface RoninEntry {
  id: string;
  kind: 'pregunta' | 'pedido';
  // Null: asked from the chat over the preview, not on a file.
  path: string | null;
  from: number | null;
  to: number | null;
  text: string;
  tone: string;
  state: string;
  sha: string | null;
  // A change's commit, whole: one from the preview opens on it (#946).
  commit: string | null;
  // The thread it opens: a question's or a change's.
  thread: string;
}

const QUESTION: Record<PrQuestion['status'], [string, string]> = {
  pending: ['run', 'en curso'],
  answering: ['run', 'en curso'],
  answered: ['ok', 'respondida'],
  failed: ['crit', 'no se pudo'],
};

// A change's state, in its color and its words: in the list and on its thread.
export const CHANGE: Record<PrChange['status'], [string, string]> = {
  pending: ['run', 'en curso'],
  working: ['run', 'en curso'],
  done: ['warn', 'sin enviar'],
  nothing: ['idle', 'sin cambios'],
  failed: ['crit', 'no se pudo'],
  undone: ['idle', 'deshecho'],
  sent: ['ok', 'enviado'],
  discarded: ['idle', 'descartado'],
  kept: ['warn', 'apartado'],
};

// A thread's anchor in the page: the list takes to it.
export const questionThread = (id: string) => `[data-question="${id}"]`;
export const changeThread = (id: string) => `[data-change="${id}"]`;

// Each question that opened a thread (one asked in it goes with it) and
// each change asked on its own; a change ronin offered in a question's
// thread is that question's, and its state is the change's.
export function roninEntries(questions: PrQuestion[] | undefined, changes: PrChange[] | undefined): RoninEntry[] {
  const made = new Map((changes ?? []).filter((c) => c.questionId).map((c) => [c.questionId!, c]));
  const asked = (questions ?? [])
    .filter((q) => !q.parentId)
    .map((q): RoninEntry => {
      const turns = (questions ?? []).filter((t) => t.id === q.id || t.parentId === q.id);
      const change = turns.map((t) => made.get(t.id)).findLast(Boolean);
      const last = turns.at(-1)!;
      const [tone, state] = change ? CHANGE[change.status] : QUESTION[last.status];

      return {
        id: `q${q.id}`,
        kind: 'pregunta',
        path: q.path,
        from: q.from,
        to: q.to,
        text: q.question,
        tone,
        state,
        sha: change?.status === 'done' ? (change.commitSha?.slice(0, 7) ?? null) : null,
        commit: change?.status === 'done' ? change.commitSha : null,
        thread: questionThread(q.id),
      };
    });
  const own = (changes ?? [])
    .filter((c) => !c.questionId)
    .map((c): RoninEntry => {
      const [tone, state] = CHANGE[c.status];

      return {
        id: `c${c.id}`,
        kind: 'pedido',
        path: c.path,
        from: c.from,
        to: c.to,
        text: c.request,
        tone,
        state,
        sha: c.status === 'done' ? (c.commitSha?.slice(0, 7) ?? null) : null,
        commit: c.status === 'done' ? c.commitSha : null,
        thread: changeThread(c.id),
      };
    });

  return [...asked, ...own];
}

// How many of them are on each file: the mark of ronin in the tree.
export function roninByFile(entries: RoninEntry[]): Map<string, number> {
  const by = new Map<string, number>();
  for (const e of entries) if (e.path) by.set(e.path, (by.get(e.path) ?? 0) + 1);

  return by;
}

// The entries by file, in the order of the files, those from the preview last.
export function roninGroups(entries: RoninEntry[], order: string[]): Array<[string | null, RoninEntry[]]> {
  const by = new Map<string | null, RoninEntry[]>();
  for (const e of entries) by.set(e.path, [...(by.get(e.path) ?? []), e]);
  const rank = (p: string | null) => (p === null ? Infinity : order.indexOf(p) === -1 ? order.length : order.indexOf(p));

  return [...by].sort(([a], [b]) => rank(a) - rank(b));
}

// The lines something was asked about, on a file: the diff marks them.
export function askedLines(entries: RoninEntry[], path: string): Set<number> {
  const lines = new Set<number>();
  for (const e of entries) {
    if (e.path !== path || e.to === null) continue;
    for (let n = e.from ?? e.to; n <= e.to; n++) lines.add(n);
  }

  return lines;
}

export const linesLabel = (e: Pick<RoninEntry, 'from' | 'to'>) =>
  e.to === null ? 'el archivo' : e.from === null || e.from === e.to ? `línea ${e.to}` : `líneas ${e.from}–${e.to}`;
