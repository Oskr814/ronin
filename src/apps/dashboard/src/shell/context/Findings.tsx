import type { ReactNode } from 'react';
import type { ChatFindingsLeft, FindingPlace } from '@apps/api/dashboard/chat/types.js';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { showFinding } from '@apps/dashboard/src/pages/item/files/findings/chat.js';
import { isDone, useFindings, type Finding } from '@apps/dashboard/src/pages/item/files/findings/model.js';
import { making, usePresentation, type PresentationRow } from '@apps/dashboard/src/pages/item/files/presentation.js';
import { activeAnswer, isAnswer, lookAtAnswer, useChosenAnswer } from '@apps/dashboard/src/pages/item/files/findings/answers.js';
import type { AnswerMark } from '@domains/review/findings/answers.js';
import { FINDING_NAMES, type FindingRefShown } from '@ui/components/conversation/ref-label.js';
import { Working } from '@ui/components/conversation/Working.js';
import { FindingIcon } from './RefChips.js';

// The findings of a PR in its chat (#1149, part 3): the talk about one in a
// block of its own, the line ronin says when an analysis asked here ends,
// the analysis going on as ronin's work, and Analizar este pull request
// while there's neither a finding nor an analysis.

const base = (path: string) => path.split('/').at(-1) ?? path;

// The PR's findings and its last analysis, for its chat.
export function useChatFindings(item: string | null, isPr: boolean, view: ChatView) {
  const on = Boolean(item) && (isPr || view.messages.some((m) => m.refs?.some((r) => r.kind === 'finding')));
  const read = useFindings(item ?? '', on).data;
  const presented = usePresentation(item ?? '', Boolean(item) && isPr).data;
  const row: PresentationRow | null = presented?.presentation ?? null;
  const findings = new Map((read?.findings ?? []).map((f) => [f.id, f]));
  // What the person sent and ronin didn't answer yet: Analizar may be on its way.
  const waiting = view.session.working !== null || view.messages.some((m) => !m.fromAgent && m.status !== 'done' && m.status !== 'failed');
  const some = (read?.findings ?? []).some((f) => f.kind !== 'covered');
  const seed = isPr && view.canWrite && read?.findings !== undefined && !some && !waiting && !(row && (making(row) || row.status === 'ready'));
  // Asked in this chat and still being made: ronin's work, at its end.
  const analyzing = row && making(row) && row.askedIn !== null && row.askedIn === view.id ? row : null;

  // Commits after the last analysis, while nothing is asked or being made (part 4).
  const unanalyzed = isPr && view.canWrite && !waiting && !(row && making(row)) ? (presented?.unanalyzed ?? null) : null;

  // The answer whose marks Archivos shows (part 5): the chosen one, else the last.
  const answer = activeAnswer(read?.answers ?? [], useChosenAnswer(item ?? ''));

  return { findings, seed, analyzing, unanalyzed, answer };
}

// «1 commit nuevo sin analizar · a1b2c3d» with Analizar lo nuevo; a click sends the message.
export function NewCommits({ unanalyzed, onAsk }: { unanalyzed: { commits: number; head: string }; onAsk(text: string): void }) {
  const n = unanalyzed.commits;

  return (
    <div className="hz-cline">
      <span>
        {n === 1 ? '1 commit nuevo sin analizar' : `${n} commits nuevos sin analizar`} · <span className="mono">{unanalyzed.head.slice(0, 7)}</span>
      </span>
      <button
        type="button"
        className="link"
        title="ronin lee solo el diff nuevo, cierra lo que se arregló y agrega lo nuevo"
        onClick={() => onAsk('Analiza lo nuevo.')}
      >
        Analizar lo nuevo
      </button>
    </div>
  );
}

// «Sin resolver», «Resuelto», «Desactualizado»: the finding as it is now.
function stateOf(f: Finding | undefined): { text: string; ok: boolean } {
  if (!f) return { text: '', ok: false };
  if (isDone(f)) return { text: 'Resuelto', ok: true };

  return { text: f.status === 'stale' ? 'Desactualizado' : 'Sin resolver', ok: false };
}

// The talk about a finding: folded to its head, with Ver en el diff.
export function FindingBlock({
  item,
  finding,
  now,
  open,
  children,
}: {
  item: string | null;
  finding: FindingRefShown;
  now: Finding | undefined;
  open: boolean;
  children: ReactNode;
}) {
  const state = stateOf(now);

  return (
    <details className={`hzblock fxk-${finding.finding}`} open={open}>
      <summary>
        <span className="chip fxchip">{FINDING_NAMES[finding.finding] ?? finding.finding}</span>
        <span className="loc" title={`${finding.path}:${finding.from}`}>
          {base(finding.path)}:{finding.from}
        </span>
        {state.text && <span className={`st${state.ok ? ' ok' : ''}`}>{state.text}</span>}
        {item && (
          <button
            type="button"
            className="link"
            onClick={(e) => {
              e.preventDefault();
              showFinding(item, finding.id);
            }}
          >
            Ver en el diff
          </button>
        )}
      </summary>
      <div className="chat">{children}</div>
    </details>
  );
}

// A chip that goes to a finding in Archivos.
function GoChip({ item, place, label, kind, before }: { item: string; place: FindingPlace; label?: string; kind?: string; before?: () => void }) {
  const where = `${base(place.path)}:${place.line}`;

  return (
    <button
      type="button"
      className={`ref finding hz-go${kind ? ` fxk-${kind}` : ''}`}
      title={`${place.path}:${place.line}`}
      onClick={() => {
        before?.();
        showFinding(item, place.id);
      }}
    >
      <FindingIcon />
      <span>{label ? `${label} · ${where}` : where}</span>
    </button>
  );
}

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

// Of the new commits only (part 4): «Se analizó 1 commit: 1 resuelto, 1 sigue, 1 nuevo.», as the API says it (analysis-note.ts).
function newLine(d: ChatFindingsLeft): string {
  const commits = d.commits ?? 0;
  const head = `${commits === 1 ? 'Se analizó' : 'Se analizaron'} ${many(commits, 'commit', 'commits')}`;
  const parts = [
    d.fixed ? many(d.fixed, 'resuelto', 'resueltos') : '',
    d.still ? `${d.still} ${d.still === 1 ? 'sigue' : 'siguen'}` : '',
    d.count ? many(d.count, 'nuevo', 'nuevos') : '',
  ].filter(Boolean);

  return parts.length ? `${head}: ${parts.join(', ')}.` : `${head}: sin cambios en los hallazgos.`;
}

// What ronin says when an analysis asked here ends: how many it left, a chip to the first, the possible errors first.
export function FindingsLeft({ data, item, text }: { data: ChatFindingsLeft; item: string | null; text: ReactNode }) {
  const followed = data.commits !== undefined;
  if (data.error || !item || (!data.count && !followed)) return text;

  const first = data.first && <GoChip item={item} place={data.first} label={followed ? 'el primero nuevo' : 'el primero'} />;

  return (
    <div className="md">
      <p>
        {followed ? newLine(data) : `${data.count === 1 ? 'Queda' : 'Quedan'} ${many(data.count, 'hallazgo', 'hallazgos')} en el diff`} {first}
      </p>
      {data.bugs.length > 0 && (
        <p>
          Primero, {data.bugs.length === 1 ? 'un posible error' : `${data.bugs.length} posibles errores`}:{' '}
          {data.bugs.map((b) => (
            <GoChip key={b.id} item={item} place={b} kind="bug" />
          ))}
        </p>
      )}
      {data.focus && (
        <p>
          {data.onFocus ? `${data.onFocus} ${data.onFocus === 1 ? 'tiene' : 'tienen'} que ver con ${data.focus}.` : `Ninguno tiene que ver con ${data.focus}.`}
        </p>
      )}
    </div>
  );
}

const ANALYZING = ['Analizando el diff', 'Buscando lo que merece un hallazgo', 'Escribiendo los hallazgos'];

// The analysis going on, as ronin's work at the end of the conversation.
export function Analyzing({ row }: { row: PresentationRow }) {
  return (
    <div className="msg ai hz-working">
      <div className="body">
        <div className="bubble">
          <Working steps={[]} since={row.requestedAt} phrases={ANALYZING} />
        </div>
      </div>
    </div>
  );
}

// «Analizar este pull request», in its integration's words; a click sends the message.
export function AnalyzeSeed({ w, onAsk }: { w: Words; onAsk(text: string): void }) {
  const este = w.change.a.startsWith('una ') ? 'esta' : 'este';

  return (
    <button
      type="button"
      className="btn-s"
      title="ronin lee el diff y deja hallazgos subrayados en las líneas"
      onClick={() => onAsk(`Analiza ${este} ${w.change.one}.`)}
    >
      Analizar {este} {w.change.one}
    </button>
  );
}

// An answer that marked the code (part 5): a chip to each mark under it.
// The one whose marks Archivos shows has a thin green line; a click on
// another, or on one of its chips, lights its marks again.
export function AnswerMarks({
  item,
  conversation,
  answerTo,
  marks,
  active,
  text,
}: {
  item: string | null;
  conversation: string | null;
  answerTo: number;
  marks: AnswerMark[];
  active: { conversation: string; n: number } | null;
  text: ReactNode;
}) {
  if (!item || !conversation) return text;

  const look = () => lookAtAnswer(item, { conversation, n: answerTo });
  const on = isAnswer(active, conversation, answerTo);

  return (
    <div className={`hz-answer${on ? ' on' : ''}`} onClick={look} title={on ? undefined : 'Ver sus marcas en el diff'}>
      {text}
      <p className="hz-marks">
        {marks.map((m) => (
          <GoChip key={m.id} item={item} place={m} kind={m.kind} before={look} />
        ))}
      </p>
    </div>
  );
}
