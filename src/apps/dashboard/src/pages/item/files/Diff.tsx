import { Fragment, useMemo, type MouseEvent, type ReactNode } from 'react';
import { lineMark } from '@apps/dashboard/src/lib/chat/refs.js';
import { highlightLines, useSyntax } from './syntax.js';
import { hunksOf, MORE_LINES, type Line, type PrFile, type SeenThread, type Side } from './diff.js';
import type { ComposerT, FilesCtx } from './types.js';
import { FileThread } from './components/FileThread.js';
import { escapeHtml, findingsOn, markHtml, marksOf } from './findings/mark.js';

export type { Composing, FilesCtx } from './types.js';

// A file's diff (#111): its hunks, the unchanged lines opened around them,
// and each thread under the line it's on, with the composer where a comment
// is being written.

// A row of the diff's table: a gap to open, a hunk's head, a line (on a
// phone or unified), or a deletion next to its addition (side by side).
type Under = { threads: SeenThread[]; comp: boolean; notes?: ReactNode };
type Row =
  | { kind: 'gap'; at: string; label: string }
  | { kind: 'hunk'; text: string }
  | { kind: 'line'; l: Line; hunk: number | null; under: Under | null }
  | { kind: 'pair'; left?: Line; right?: Line; hunk: number; under: Under | null };

// The rows of one file's diff, and which threads found their line.
export function diffRows(ctx: FilesCtx, file: PrFile, threads: SeenThread[]): { rows: Row[]; placed: Set<SeenThread> } {
  const placed = new Set<SeenThread>();
  const at = new Map<string, SeenThread[]>();
  for (const t of threads)
    if (t.subject === 'line' && t.line !== null && !t.isOutdated) at.set(`${t.side}:${t.line}`, [...(at.get(`${t.side}:${t.line}`) ?? []), t]);
  const c = ctx.comp;
  // Under a line: its threads, then the composer when it ends there.
  const under = (side: Side, num: number | undefined): Under | null => {
    if (num === undefined) return null;
    const list = at.get(`${side}:${num}`) ?? [];
    for (const t of list) placed.add(t);
    const comp = Boolean(c && c.path === file.path && c.subject === 'line' && !c.reply && c.side === side && c.line === num);
    const notes = side === 'RIGHT' ? ctx.notes?.(file.path, num) : null;
    return list.length || comp || notes ? { threads: list, comp, ...(notes ? { notes } : {}) } : null;
  };
  const both = (a: Under | null, b: Under | null): Under | null =>
    a || b ? { threads: [...(a?.threads ?? []), ...(b?.threads ?? [])], comp: Boolean(a?.comp || b?.comp) } : null;
  const content = ctx.contents.get(`${ctx.item.id}|${file.path}`);
  const lines = content?.lines;
  const shown = ctx.exp[file.path] ?? {};
  const hunks = hunksOf(file);
  const rows: Row[] = [];
  const lineRow = (l: Line, hunk: number | null) =>
    rows.push({ kind: 'line', l, hunk, under: under(l.t === 'del' ? 'LEFT' : 'RIGHT', l.t === 'del' ? l.o : l.n) });
  // Lines shown around the hunks can't be commented: GitHub takes only lines of the diff.
  const ctxRow = (o: number, n: number) => lineRow({ t: 'eq', o, n, text: lines![n - 1] ?? '' }, null);
  let prevNew = 0;
  hunks.forEach((h, k) => {
    const gap = h.newStart - 1 - prevNew;
    if (gap > 0 && !ctx.readOnly) {
      const open = lines ? Math.min(shown[k] ?? 0, gap) : 0;
      if (gap - open > 0)
        rows.push({ kind: 'gap', at: String(k), label: `Mostrar ${Math.min(MORE_LINES, gap - open)} líneas más (${gap - open} sin cambios)` });
      for (let n = h.newStart - open; n < h.newStart; n++) ctxRow(n + h.oldStart - h.newStart, n);
    }
    rows.push({ kind: 'hunk', text: `@@ −${h.oldStart} +${h.newStart} @@ ${h.ctx}` });
    if (!ctx.split) for (const l of h.lines) lineRow(l, k);
    else {
      // Side by side: a run of deletions next to the additions that replace it.
      const pair = (left: Line | undefined, right: Line | undefined) =>
        rows.push({
          kind: 'pair',
          left,
          right,
          hunk: k,
          under: both(left && left.t === 'del' ? under('LEFT', left.o) : null, right ? under('RIGHT', right.n) : null),
        });
      for (let i = 0; i < h.lines.length;) {
        if (h.lines[i].t === 'eq') {
          pair(h.lines[i], h.lines[i]);
          i++;
          continue;
        }
        const dels: Line[] = [];
        const adds: Line[] = [];
        while (i < h.lines.length && h.lines[i].t === 'del') dels.push(h.lines[i++]);
        while (i < h.lines.length && h.lines[i].t === 'add') adds.push(h.lines[i++]);
        for (let j = 0; j < Math.max(dels.length, adds.length); j++) pair(dels[j], adds[j]);
      }
    }
    prevNew = h.newEnd;
  });
  // After the last hunk: how much is left is known once the file is read.
  const last = hunks[hunks.length - 1];
  if (last && file.status !== 'added' && !ctx.readOnly) {
    const tail = lines ? lines.length - prevNew : null;
    const open = lines && tail !== null ? Math.min(shown.end ?? 0, tail) : 0;
    for (let n = prevNew + 1; n <= prevNew + open; n++) ctxRow(n + last.oldEnd - last.newEnd, n);
    if (tail === null) rows.push({ kind: 'gap', at: 'end', label: 'Mostrar más líneas' });
    else if (tail - open > 0)
      rows.push({ kind: 'gap', at: 'end', label: `Mostrar ${Math.min(MORE_LINES, tail - open)} líneas más (${tail - open} hasta el final)` });
  }
  return { rows, placed };
}

const MARK = { add: '+', del: '−', eq: ' ' };

export function DiffTable({ ctx, file, rows, Composer }: { ctx: FilesCtx; file: PrFile; rows: Row[]; Composer: ComposerT }) {
  const cols = ctx.split ? 4 : 3;
  const c = ctx.comp;
  // Its code in colors (#657), once its language's grammar is here (syntax.ts).
  const colored = useSyntax(file.path);
  const colors = useMemo(() => (colored ? highlightLines(file.path, linesOf(rows)) : new Map<string, string>()), [colored, file.path, rows]);
  // The findings on it (#1149), underlined on their piece of code, over the colors.
  const found = ctx.findings?.get(file.path);
  const code = (l: Line, cell: Side | 'both' = 'both') => {
    const html = colors.get(l.t === 'del' ? `o${l.o}` : `n${l.n}`);
    const marks = marksOf(l.text, findingsOn(found, l, cell));
    if (marks.length) return <span className="hl" dangerouslySetInnerHTML={{ __html: markHtml(html ?? escapeHtml(l.text), marks) }} />;

    return html === undefined ? l.text : <span className="hl" dangerouslySetInnerHTML={{ __html: html }} />;
  };
  const content = ctx.contents.get(`${ctx.item.id}|${file.path}`);
  // The line being commented on, or the range: on one side, inside one hunk.
  const sel = (side: Side, num: number | undefined) =>
    Boolean(
      c &&
      num !== undefined &&
      c.path === file.path &&
      c.subject === 'line' &&
      !c.reply &&
      c.side === side &&
      num >= (c.startLine ?? c.line!) &&
      num <= c.line!,
    );
  // A line number: comment it; with Shift, from the line already chosen to this one (same side, same hunk).
  const pick = (e: MouseEvent, side: Side, line: number, hunk: number) => {
    if (e.shiftKey && c && c.path === file.path && c.subject === 'line' && !c.reply && c.side === side && c.hunk === hunk) {
      const from = Math.min(c.anchor!, line);
      const to = Math.max(c.anchor!, line);
      ctx.openComposer({ path: file.path, subject: 'line', side, hunk, anchor: c.anchor, line: to, ...(from !== to ? { startLine: from } : {}) });
      return;
    }
    ctx.openComposer({ path: file.path, subject: 'line', side, hunk, anchor: line, line });
  };
  // A line number that opens the composer: its side and number, and its hunk (a range can't go past it).
  const num = (cls: string, side: Side, n: number | undefined, hunk: number | null, text = '') =>
    n === undefined ? (
      <td className={`n ${cls}`} />
    ) : ctx.readOnly && ctx.onLine && side === 'RIGHT' ? (
      <td className={`n ${cls} fl`} title="Comentar esta línea para ronin" onClick={(e) => ctx.onLine!(file.path, n, text, e.currentTarget)}>
        {n}
      </td>
    ) : hunk === null || ctx.readOnly ? (
      <td className={`n ${cls}`}>{n}</td>
    ) : (
      <td className={`n ${cls} fl`} title="Comentar esta línea (Shift+clic: hasta aquí)" onClick={(e) => pick(e, side, n, hunk)}>
        {n}
      </td>
    );
  const threads = (u: Under | null) =>
    u && (
      <tr className="fthreads">
        <td colSpan={cols}>
          {u.threads.map((t) => (
            <FileThread key={t.url} ctx={ctx} t={t} Composer={Composer} />
          ))}
          {u.comp && <Composer ctx={ctx} file={file} />}
          {u.notes}
        </td>
      </tr>
    );
  const cell = (l: Line | undefined, side: Side, n: number | undefined, hunk: number) => {
    if (!l)
      return (
        <>
          <td className="n none" />
          <td className="c none" />
        </>
      );
    const on = sel(side, n) ? ' sel' : side === 'RIGHT' && n !== undefined && ctx.marked?.has(n) ? ' asked' : '';
    return (
      <>
        {num(`${l.t}${on}`, side, n, hunk, l.text)}
        <td className={`c ${l.t}${on}`}>
          <span className="m">{MARK[l.t]}</span>
          {code(l, side)}
        </td>
      </>
    );
  };
  const row = (r: Row, i: number): ReactNode => {
    switch (r.kind) {
      case 'gap':
        return (
          <tr key={i} className="fgap">
            <td colSpan={cols}>
              <button disabled={content?.loading} onClick={() => void ctx.showMore(file.path, r.at, MORE_LINES)}>
                ↕ {content?.loading ? 'Leyendo…' : r.label}
              </button>
              {content?.error && (
                <>
                  {' '}
                  <span className="bad">{content.error}</span>
                </>
              )}
            </td>
          </tr>
        );
      case 'hunk':
        return (
          <tr key={i} className="fhunk">
            <td colSpan={cols}>{r.text}</td>
          </tr>
        );
      case 'line': {
        const side = r.l.t === 'del' ? 'LEFT' : 'RIGHT';
        // Named by its side and number.
        const k = r.l.t === 'del' ? `o${r.l.o}` : `n${r.l.n}`;
        // Asked of ronin (#960): its lines stay marked.
        const asked = side === 'RIGHT' && r.l.n !== undefined && ctx.marked?.has(r.l.n) ? ' asked' : '';
        return (
          <Fragment key={i}>
            <tr
              data-k={k}
              data-line={side === 'RIGHT' ? r.l.n : undefined}
              className={`ln ${r.l.t}${sel(side, side === 'LEFT' ? r.l.o : r.l.n) ? ' sel' : asked}${side === 'RIGHT' ? lineMark(ctx.item.id, file.path, r.l.n) : ''}`}
            >
              {num('', 'LEFT', r.l.o, r.hunk)}
              {num('', 'RIGHT', r.l.n, r.hunk, r.l.text)}
              <td className="c">
                <span className="m">{MARK[r.l.t]}</span>
                {code(r.l)}
              </td>
            </tr>
            {threads(r.under)}
          </Fragment>
        );
      }
      case 'pair':
        return (
          <Fragment key={i}>
            <tr data-line={r.right?.n} className={`ln${lineMark(ctx.item.id, file.path, r.right?.n)}`}>
              {cell(r.left, 'LEFT', r.left?.o, r.hunk)}
              {cell(r.right, 'RIGHT', r.right?.n, r.hunk)}
            </tr>
            {threads(r.under)}
          </Fragment>
        );
    }
  };
  return (
    <table className={`fdiff${ctx.split ? ' split' : ''}`}>
      {ctx.split ? (
        <colgroup>
          <col className="cn" />
          <col />
          <col className="cn" />
          <col />
        </colgroup>
      ) : (
        <colgroup>
          <col className="cn" />
          <col className="cn" />
          <col />
        </colgroup>
      )}
      <tbody>{rows.map(row)}</tbody>
    </table>
  );
}

// The lines of a diff's rows, in order, each once (an unchanged line is on
// both sides of a split diff).
function linesOf(rows: Row[]): Line[] {
  const seen = new Set<Line>();
  for (const r of rows) {
    if (r.kind === 'line') seen.add(r.l);
    else if (r.kind === 'pair') {
      if (r.left) seen.add(r.left);
      if (r.right) seen.add(r.right);
    }
  }
  return [...seen];
}
