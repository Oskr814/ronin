import { useEffect, useMemo, useRef } from 'react';
import { addChatRef } from '@apps/dashboard/src/lib/chat/refs.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { fileAnchor, type PrFile } from '../diff.js';
import { toolbarHeight } from '../toolbarHeight.js';
import { byFile, inDiffOrder, isPending, pendingByFile, useFindings, useFindingToggle, type Finding } from './model.js';
import type { PopHandle } from './Popover.js';
import { stepFinding } from './step.js';
import { findingRef, takeFindingJump } from './chat.js';
import { activeAnswer, shownFindings, useChosenAnswer } from './answers.js';

// What Archivos does with a PR's findings (#1149, part 2): read them, each
// file's, how many are still to resolve, going from one to the next (n/p),
// and resolving them.

interface Args {
  key: string;
  // The files as Archivos shows them: the order n and p go in.
  files: PrFile[];
  on: boolean;
  // Going to a file, landing on a node of it (useFileNav's `go`).
  go(path: string, comment?: string, thread?: string): void;
  failed(e: unknown): boolean;
}

export function useFindingsView({ key, files, on, go, failed }: Args) {
  const shell = useShell();
  const me = useSession().me;
  const read = useFindings(key, on).data;
  const toggleOne = useFindingToggle(key);
  const pop = useRef<PopHandle | null>(null);
  // The one gone to last: n and p go on from it.
  const cur = useRef<string | null>(null);
  // Of the «covered» marks, those of the answer looked at (part 5).
  const picked = useChosenAnswer(key);
  const answer = useMemo(() => activeAnswer(read?.answers ?? [], picked), [read, picked]);
  const all = useMemo(() => shownFindings(read?.findings ?? [], answer), [read, answer]);
  // The answer's marks in the diff's order: what ‹ n/N › counts on one of them.
  const marks = useMemo(() => marksInOrder(all, files, answer?.ids ?? []), [all, files, answer]);
  const order = useMemo(() => inDiffOrder(all, files), [all, files]);
  const perFile = useMemo(() => byFile(all), [all]);
  const pending = useMemo(() => pendingByFile(perFile), [perFile]);
  const total = order.filter(isPending).length;

  const goFinding = (f: Finding) => {
    cur.current = f.id;
    go(f.path, undefined, `#fx-${f.id}`);
    pop.current?.pin(f.id);
  };
  const step = (dir: 1 | -1) => {
    const at = pop.current?.current() ?? cur.current;
    const s = stepFinding(order, at && order.some((f) => f.id === at) ? at : null, dir, firstBelow(order));
    if (s.note) shell.toast(s.note);
    if (!('id' in s)) return;

    const f = order.find((x) => x.id === s.id);
    if (f) goFinding(f);
  };
  // Agregar al chat (part 3): a chip in the chat's box, with the diff around it.
  const chat = (f: Finding) => addChatRef(key, findingRef(f, files));

  // A chip of the chat asked to go to one: once the findings are read. No deps: it looks on every render, and takes it once.
  useEffect(() => {
    const id = takeFindingJump(key, read ? all.map((f) => f.id) : null);
    const f = id ? all.find((x) => x.id === id) : undefined;
    if (f) goFinding(f);
  });

  // From one of the answer's marks to the next, round.
  const stepMark = (dir: 1 | -1) => {
    const at = marks.findIndex((f) => f.id === (pop.current?.current() ?? cur.current));
    const f = marks[(at + dir + marks.length) % marks.length];
    if (f && at >= 0) goFinding(f);
  };

  const toggle = (f: Finding, resolve: boolean) => {
    toggleOne(f, resolve, me).catch((e: unknown) => {
      if (!failed(e)) shell.toast(`No se pudo ${resolve ? 'resolver' : 'volver a abrir'} el hallazgo: ${(e as Error).message}`);
    });
  };

  return { all, order, marks, perFile, pending, total, pop, step, stepMark, toggle, chat, goFinding, close: () => pop.current?.close() ?? false };
}

// The first finding of the order at or under the top of the view; one whose
// underline isn't drawn goes by its file's card. -1 if all are above it.
function firstBelow(order: Finding[]): number {
  const list = document.getElementById('fdiffs');
  if (!list) return 0;

  const top = list.getBoundingClientRect().top + toolbarHeight(list);

  return order.findIndex((f) => {
    const node = document.getElementById(`fx-${f.id}`) ?? document.getElementById(fileAnchor(f.path));

    return (node?.getBoundingClientRect().top ?? 0) >= top;
  });
}

// An answer's «covered» marks shown, by the files as Archivos shows them, then by line.
function marksInOrder(all: Finding[], files: PrFile[], ids: string[]): Finding[] {
  const at = new Map(files.map((f, i) => [f.path, i]));
  const index = (f: Finding) => at.get(f.path) ?? files.length;

  return all.filter((f) => f.kind === 'covered' && ids.includes(f.id)).sort((a, b) => index(a) - index(b) || a.lineFrom - b.lineFrom);
}
