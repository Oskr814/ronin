import { useLayoutEffect, useRef } from 'react';
import { useCommonWords } from '@apps/dashboard/src/shell/hooks.js';

// An agent's run as the pages that list them show it (a portal request's,
// a meeting's): its card, its transcript and how it ended, written as app.js
// wrote them.

const MIN = 60e3;

// [the dot's class, a chip's, in words].
export const RUN_STATE: Record<string, [string, string, string]> = {
  running: ['live', 'run', 'trabajando'],
  ok: ['ok', 'ok', 'terminó bien'],
  error: ['crit', 'crit', 'falló'],
  timeout: ['crit', 'crit', 'se pasó del tiempo'],
  usage_limit: ['warn', 'warn', 'sin cuota del agente'],
  cut: ['crit', 'crit', 'se cortó'],
  cancelled: ['warn', 'warn', 'cancelada'],
  blocked: ['crit', 'crit', 'bloqueado'],
  waiting: ['warn', 'warn', 'esperando a alguien'],
  open: ['pending', 'idle', 'abierto'],
};
const VERB: Record<string, string> = {
  Bash: 'Corrió',
  Read: 'Leyó',
  Edit: 'Editó',
  MultiEdit: 'Editó',
  Write: 'Escribió',
  NotebookEdit: 'Editó',
  Grep: 'Buscó',
  Glob: 'Buscó',
  WebFetch: 'Abrió',
  WebSearch: 'Buscó en la web',
  Task: 'Lanzó un agente',
  Agent: 'Lanzó un agente',
  TodoWrite: 'Anotó tareas',
};
// A task type in words (fix-issue → "Resolver issue").
const TYPE: Record<string, string> = {
  plan: 'Planificar',
  'implement-slice': 'Implementar una parte',
  'fix-issue': 'Resolver issue',
  'fix-review': 'Responder review',
  // Before it was only asked for in the chat (/fix-ci): the runs of the history keep their name.
  'fix-e2e': 'Arreglar e2e',
  'review-request': 'Pedido en review',
  'fix-comments': 'Aplicar comentarios',
  'fix-comments-external': 'Aplicar comentarios',
  'resolve-conflicts': 'Resolver conflictos',
  'thread-reply-external': 'Responder hilo',
  'external-review': 'Review externa',
  'internal-review': 'Review interna',
  'review-pr': 'Review',
  'fix-internal-review': 'Atender review interna',
  'fix-findings': 'Atender hallazgos',
  spike: 'Spike',
  'write-spec': 'Escribir spec',
  // Before #831: the runs of the history keep their name.
  'revise-spec': 'Conversar el spec',
  'write-update': 'Novedades',
  'explore-inventory': 'Inventario de exploración',
  'explore-focus': 'Foco de exploración',
  'explore-function': 'Explorar',
  'explore-evaluate': 'Evaluar exploración',
  'explore-redo-after': 'Rehacer captura',
  'explore-feedback': 'Comentarios de exploración',
  'commit-subject': 'Mensaje de commit',
  'prepare-preview-data': 'Datos de preview',
  'preview-seed-catalog': 'Catálogo de seeds',
  // Old runs: the step before the data, gone since previews prepare it straight.
  'preview-data-triage': 'Revisión de los seeds',
  'preview-data-delta': 'Datos de preview al actualizarse',
  'preview-app-manifest': 'Ajustar el arranque',
  'portal-request': 'Pedido del portal',
  'portal-interview': 'Respuestas de la entrevista',
  'portal-prototype': 'Prototipo del portal',
  'issue-prototype': 'Prototipo',
  'spec-prototype': 'Prototipo del spec',
  'portal-reproduce': 'Reproducción del portal',
  'meeting-read': 'Lectura de reunión',
  'order-issues': 'Orden de los issues',
  'chat-summary': 'Resumen de un chat',
  'review-asks': 'Lo que la review no vio',
  'report-error': 'Reporte de un error',
  'present-pr': 'Analizar el cambio',
  'present-answer': 'Pregunta de la presentación',
  'pr-question': 'Pregunta sobre las líneas',
  'live-edit': 'Edición en vivo',
  chat: 'Chat',
};
export const typeName = (type: string) => TYPE[type] ?? type;
// Runs that are steps of one thing (platform/agents/run-group.ts): a preview's seed
// catalog and its data are one preview.
const GROUP_NAME: Record<string, string> = { preview: 'Preview' };
export const groupName = (run: { group?: string }) => (run.group ? GROUP_NAME[run.group.split(':')[0]] : undefined);
// What a run is: its group's name, or its own task's.
export const runKind = (run: { group?: string; taskType: string }) => groupName(run) ?? typeName(run.taskType);
// A step of a group says which one: "Preview: Revisión de los seeds".
// The one that implements a slice, which: "Implementar la parte 2".
export const runTitle = (run: { group?: string; taskType: string; sliceIndex?: number; prNumber?: number }) => {
  if (run.taskType === 'implement-slice' && run.sliceIndex !== undefined) return `Implementar la parte ${run.sliceIndex + 1}`;
  if (beforePublishing(run)) return BEFORE_PUBLISHING[run.taskType]!;

  return groupName(run) ? `${groupName(run)}: ${typeName(run.taskType)}` : typeName(run.taskType);
};
// The runs on a part ronin hasn't published yet (#1220): its review, its
// fixes and its presentation, before its pull request is opened. A part's,
// without a pull request.
const BEFORE_PUBLISHING: Record<string, string> = {
  'review-pr': 'Revisar antes de publicar',
  'fix-findings': 'Corregir antes de publicar',
  'pr-question': 'Analizar antes de publicar',
};
export const beforePublishing = (run: { taskType: string; sliceIndex?: number; prNumber?: number }) =>
  run.taskType in BEFORE_PUBLISHING && run.sliceIndex !== undefined && run.prNumber === undefined;
// Which slice any other run is about, after its title.
export const runSlice = (run: { taskType: string; sliceIndex?: number }) =>
  run.sliceIndex !== undefined && run.taskType !== 'implement-slice' ? `, parte ${run.sliceIndex + 1}` : '';

export function duration(ms: number): string {
  const m = Math.round(ms / MIN);
  return m < 1 ? `${Math.round(ms / 1000)} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
// How long a run took, in a list of runs: or that it's going on, or nothing to say.
export const runTook = (run: { state: string; durationMs?: number }) =>
  run.durationMs !== undefined ? duration(run.durationMs) : run.state === 'running' ? 'en curso' : '—';
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
}

export const Dot = ({ cls }: { cls: string }) => <span className={`dot ${cls}`} aria-hidden="true" />;
// `still`: going on, but told as such somewhere else on the screen, which
// is the one that spins (#519). One loader per thing going on.
export const RunDot = ({ state, still = false }: { state: string; still?: boolean }) => (
  <Dot cls={still && state === 'running' ? 'run' : (RUN_STATE[state] ?? RUN_STATE.error)[0]} />
);

// How long it's been going: the shell's clock (tickClocks) moves every
// [data-since] each second; this only writes the first.
export function Since({ at, className }: { at: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.textContent = clock(Date.now() - Date.parse(at));
  }, [at]);
  return <span ref={ref} className={className} data-since={at} />;
}

export interface RunLike {
  runId: string;
  taskType: string;
  state: string;
  group?: string;
  issueNumber?: number;
  prNumber?: number;
  startedAt: string;
  durationMs?: number;
  lastStep?: string;
}

// Still while it runs: the page's «Ahora» card is the one that spins (#519).
export function RunCard({ run, onOpen }: { run: RunLike; onOpen: (runId: string) => void }) {
  const common = useCommonWords();
  const live = run.state === 'running';
  const facts = [run.durationMs !== undefined ? duration(run.durationMs) : null, RUN_STATE[run.state]?.[2]].filter(Boolean).join(' · ');
  return (
    <div className="pd-run">
      <RunDot state={run.state} still />
      <span className="nm">
        {typeName(run.taskType)}
        {run.issueNumber ? ` · #${run.issueNumber}` : run.prNumber ? ` · ${common.change.one} ${common.change.ref(run.prNumber)}` : ''}
      </span>
      <span className="st">{live ? <Since at={run.startedAt} /> : facts}</span>
      <button className="go" onClick={() => onOpen(run.runId)}>
        {live ? 'Ver en vivo' : 'Ver corrida'} →
      </button>
      {run.lastStep && (
        <span className="last">
          {live ? '▸' : 'último:'} {run.lastStep}
        </span>
      )}
    </div>
  );
}

export interface RunLine {
  type: string;
  text?: string;
  name?: string;
  summary?: unknown;
}

// What's between backticks, as code: what an agent says is short Markdown,
// cut to a line.
const coded = (text: string) => text.split(/`([^`]+)`/).map((piece, i) => (i % 2 ? <code key={i}>{piece}</code> : piece));
// A path inside the checkout from its root, and what was cut (the agents'
// logs say it in English) with «…».
const tidy = (text: string, root?: string) => (root ? text.replaceAll(`${root}/`, '') : text).replace(/… \[truncated\]$/, '…');

function Step({ line, root }: { line: RunLine; root?: string }) {
  const text = tidy(line.text ?? '', root);
  if (line.type === 'text') return <div className="say">{coded(text)}</div>;
  if (line.type === 'tool_error') return <div className="out">{text}</div>;
  if (line.type === 'tool') {
    const summary = tidy(String(line.summary ?? ''), root).replace(/^\$ /, '');
    return (
      <div className="step">
        <b>{VERB[line.name ?? ''] ?? line.name}</b> <span className="arg">{summary}</span>
      </div>
    );
  }
  return null;
}

// The answer some agents end with, which is for ronin to read.
const ANSWER = /^(```(json)?\s*)?\{\s*"/;

// A run's transcript: its steps, or that there are none yet. `root`: the
// checkout it ran in; `ended`: its last words may be its answer.
export function Steps({ lines, root, ended = false }: { lines: RunLine[]; root?: string; ended?: boolean }) {
  const said = lines.filter((line) => ['text', 'tool_error', 'tool'].includes(line.type));
  const last = said.at(-1);
  const shown = ended && last?.type === 'text' && ANSWER.test(last.text ?? '') ? said.slice(0, -1) : said;

  return shown.length ? (
    <>
      {shown.map((line, i) => (
        <Step key={i} line={line} root={root} />
      ))}
    </>
  ) : (
    <div className="empty">{ended ? 'El agente no dejó pasos.' : 'El agente todavía no hizo nada.'}</div>
  );
}

export function Ending({ summary }: { summary: { state: string; durationMs?: number; error?: string } }) {
  const extra = summary.durationMs !== undefined ? duration(summary.durationMs) : '';
  switch (summary.state) {
    case 'ok':
      return (
        <div className="end ok">
          <b>Terminó bien.</b> {extra}
        </div>
      );
    case 'timeout':
      return (
        <div className="end crit">
          <b>Se pasó del tiempo límite</b> y se cortó. {extra}
        </div>
      );
    case 'usage_limit':
      return (
        <div className="end warn">
          <b>Se quedó sin cuota del agente.</b> Se retoma cuando vuelva la cuota, sin gastar un intento.
        </div>
      );
    case 'cancelled':
      return (
        <div className="end warn">
          <b>Cancelada.</b> {summary.error ?? ''}
        </div>
      );
    case 'cut':
      return (
        <div className="end crit">
          <b>Se cortó:</b> el proceso terminó sin cerrar la corrida.
        </div>
      );
    case 'error':
      return (
        <div className="end crit">
          <b>Falló.</b> {summary.error ?? ''}
        </div>
      );
    default:
      return null;
  }
}

// What the agent did, step by step, and how it ended.
export function Transcript({ run }: { run: { lines: RunLine[]; summary: { state: string; durationMs?: number; error?: string } } }) {
  return (
    <div className="tx pd-tx">
      <Steps lines={run.lines} />
      <Ending summary={run.summary} />
    </div>
  );
}

// What's on its way, in the shape it'll have (#372): the page doesn't jump
// when it comes. Only the four that take a while: an item's page, a run's
// transcript, the requests' list and the runs' history.
const SKELETONS: Record<'ficha' | 'tx' | 'list' | 'hist', string[]> = {
  ficha: ['h', 's', 'gap', '', 'm', '', 's'],
  tx: ['m', 's', '', 'm', 's', ''],
  list: ['row', 'row', 'row', 'row'],
  hist: ['s', 'row', 'row', 'row'],
};
export function Skeleton({ kind, label = 'Cargando…' }: { kind: keyof typeof SKELETONS; label?: string }) {
  return (
    <div className={`skel skel-${kind}`} role="status" aria-busy="true">
      <span className="sr">{label}</span>
      {SKELETONS[kind].map((cls, i) => (
        <i key={i} className={cls} aria-hidden="true" />
      ))}
    </div>
  );
}
