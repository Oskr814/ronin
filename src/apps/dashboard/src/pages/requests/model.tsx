import type { RequestDetail, RequestRow } from '@apps/dashboard/src/api.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { githubWebUrl } from '@apps/dashboard/src/lib/github-web.js';

// What the list and a request's page share: the states, the steps a request
// goes through and who it waits on, written as the portal's people and the
// team read them.

export type Detail = RequestDetail;
export type Row = RequestRow;
export type Message = Detail['messages'][number];
export type Entry = Detail['activity']['entries'][number];
export type RequestEvent = Detail['activity']['untimed'][number];
export type Reproduction = NonNullable<Detail['bug']>['reproductions'][number];

// Read again every ten seconds, as the tablero did (PEDIDO_EVERY_MS).
export const EVERY_MS = 10_000;

export const STATUS: Record<string, [string, string]> = {
  thinking: ['run', 'ronin lo está leyendo'],
  asking: ['warn', 'Espera a la persona'],
  answered: ['idle', 'Respondido'],
  interviewing: ['warn', 'Espera sus respuestas'],
  confirming: ['warn', 'Espera que confirme'],
  minor: ['run', 'Armando el prototipo'],
  proposed: ['warn', 'Espera que apruebe'],
  'awaiting-dev': ['decide', 'Decidir si se hace'],
  approved: ['run', 'Aprobado'],
  reproducing: ['run', 'Reproduciendo el error'],
  fixing: ['run', 'En corrección'],
  done: ['ok', 'Listo'],
  resolved: ['ok', 'Resuelto por el equipo'],
  declined: ['idle', 'No se hará'],
  cancelled: ['idle', 'Cancelado'],
  big: ['warn', 'En el equipo'],
};
export const CLOSED = ['done', 'resolved', 'declined', 'cancelled'];
// A reported error's tries at reproducing it (#137), and how many it gets.
export const REPRODUCTIONS = 2;

export { ICON } from '@apps/dashboard/src/lib/icons.js';

export const imagePath = (n: number, file: string) => `/api/requests/${n}/img/${encodeURIComponent(file)}`;
export const firstName = (name: string | null | undefined) => String(name ?? '').split(' ')[0];
export { repoShort } from '@apps/dashboard/src/lib/format.js';
const safeRepo = (repo: string) => /^[\w.-]+\/[\w.-]+$/.test(repo);
export const issueUrl = (repo: string, number: number) => (safeRepo(repo) ? githubWebUrl(`${repo}/issues/${number}`) : null);
export const prUrl = (repo: string, number: number) => (safeRepo(repo) ? githubWebUrl(`${repo}/pull/${number}`) : null);

// `mine`: the one looking at it can decide it (#406).
export function waitsLabel(p: Row, w: Words, mine = false): string {
  const who = firstName(p.person);
  if (p.personReplied) return `${who} respondió: leerlo`;
  switch (p.waitsOn) {
    case 'person':
      return p.status === 'proposed'
        ? `${who}: aprobar o ajustar`
        : p.status === 'interviewing'
          ? `${who}: responder las preguntas`
          : p.status === 'confirming'
            ? `${who}: confirmar el resumen`
            : `${who}: responder`;
    case 'ronin':
      return p.running
        ? 'ronin trabajando'
        : p.status === 'approved' && (p.issue || p.work)
          ? `ronin: el cambio en ${p.issue ? `#${p.issue}` : p.work!.key}`
          : p.status === 'fixing' && (p.issue || p.work)
            ? `ronin: el arreglo en ${p.issue ? `#${p.issue}` : p.work!.key}`
            : p.status === 'minor'
              ? 'ronin: el prototipo'
              : p.status === 'reproducing'
                ? 'ronin: reproducirlo'
                : p.status === 'thinking'
                  ? 'ronin: leerlo'
                  : 'ronin: abrir el issue';
    case 'team':
      return p.status === 'awaiting-dev'
        ? mine
          ? 'Tú: aprobar o no hacerlo'
          : 'Un dev: decidir si se hace'
        : p.pr
          ? `Un dev: aprobar ${w.change.the} ${w.change.ref(p.pr)}`
          : `El equipo: ${p.issue ? `#${p.issue}` : (p.work?.key ?? 'su issue')}`;
    default:
      return CLOSED.includes(p.status) ? 'Cerrado' : 'Nadie';
  }
}

// What the steps need of a request: a row has the verdict's kind and how
// many prototypes; a request's page, the verdict and the prototypes.
interface Staged {
  repo: string;
  status: string;
  bug: unknown;
  issue?: unknown;
  pr?: number | null;
  verdict?: string | { kind: string } | null;
  prototypes: number | unknown[];
  // Proposals in words only (#409), and whether the last one was.
  proposals?: number;
  worded?: boolean;
}
interface Stage {
  cur: number;
  tone: string;
  skip: number[];
  labels: string[];
}

// A reported error's six steps (#137): no prototype nor approval, its
// reproduction instead.
function bugStage(p: Staged, w: Words): Stage {
  const big = p.status === 'big' || p.status === 'resolved';
  const labels = ['Pedido', 'Error', 'Reproducción', big ? 'Issue del equipo' : 'Issue', capital(w.change.one), big ? 'Resuelto' : 'Listo'];
  let cur;
  let tone = 'run';
  switch (p.status) {
    case 'thinking':
    case 'asking':
    case 'answered':
      cur = 1;
      tone = p.status === 'asking' ? 'warn' : p.status === 'answered' ? 'idle' : 'run';
      break;
    case 'reproducing':
      cur = 2;
      break;
    case 'awaiting-dev':
      cur = 3;
      tone = 'warn';
      labels[3] = 'Decisión del equipo';
      break;
    case 'fixing':
      cur = p.pr ? 4 : 3;
      tone = p.pr ? 'warn' : 'run';
      break;
    case 'big':
      cur = p.pr ? 4 : 3;
      tone = p.issue ? 'warn' : 'run';
      break;
    case 'done':
    case 'resolved':
      cur = 6;
      break;
    case 'declined':
      cur = 5;
      tone = 'crit';
      labels[5] = 'No se hará';
      break;
    default:
      cur = p.issue ? 3 : 2;
      tone = 'idle';
      labels[cur] = 'Cancelado';
  }
  return { cur, tone, skip: [], labels };
}

// The seven steps, which one it's on and how.
export function stage(p: Staged, w: Words): Stage {
  if (p.bug) return bugStage(p, w);
  const verdict = typeof p.verdict === 'string' ? p.verdict : p.verdict?.kind;
  const prototypes = (Array.isArray(p.prototypes) ? p.prototypes.length : p.prototypes) + (p.proposals ?? 0);
  const big = p.status === 'big' || p.status === 'resolved' || verdict === 'big';
  const skip = big && !prototypes ? [2, 3] : [];
  const labels = [
    'Pedido',
    'Conversación',
    p.worded ? 'Propuesta' : 'Prototipo',
    'Aprobación',
    big ? 'Issue del equipo' : 'Issue',
    capital(w.change.one),
    big ? 'Resuelto' : 'Listo',
  ];
  let cur;
  let tone = 'run';
  switch (p.status) {
    case 'thinking':
    case 'asking':
    case 'answered':
      cur = 1;
      tone = p.status === 'asking' ? 'warn' : p.status === 'answered' ? 'idle' : 'run';
      break;
    case 'interviewing':
    case 'confirming':
      cur = 1;
      tone = 'warn';
      break;
    case 'minor':
      cur = 2;
      break;
    case 'proposed':
      cur = 3;
      tone = 'warn';
      break;
    case 'awaiting-dev':
      cur = 3;
      tone = 'warn';
      labels[3] = 'Decisión del equipo';
      break;
    case 'approved':
      cur = p.pr ? 5 : 4;
      tone = p.pr ? 'warn' : 'run';
      break;
    case 'big':
      cur = p.pr ? 5 : 4;
      tone = p.issue ? 'warn' : 'run';
      break;
    case 'done':
    case 'resolved':
      cur = 7;
      break;
    case 'declined':
      cur = 6;
      tone = 'crit';
      labels[6] = 'No se hará';
      break;
    default:
      cur = p.issue ? 4 : prototypes ? 3 : 1;
      tone = 'idle';
      labels[cur] = 'Cancelado';
  }
  return { cur, tone, skip, labels };
}

export function Mini({ p }: { p: Staged }) {
  const { cur, tone, skip, labels } = stage(p, useWords()(p.repo));
  return (
    <span className="pd-mini" aria-hidden="true">
      {labels.map((_, i) => (
        <i key={i} className={skip.includes(i) ? '' : i < cur ? 'ok' : i === cur ? tone : ''} />
      ))}
    </span>
  );
}

export function Stepper({ p }: { p: Staged }) {
  const { cur, tone, skip, labels } = stage(p, useWords()(p.repo));
  return (
    <div className="pd-steps">
      {labels.map((label, i) => {
        const cls = skip.includes(i) ? 'skip' : i < cur ? 'ok' : i === cur ? tone : '';
        return [
          i ? <span key={`l${i}`} className={`ln ${i <= cur && !skip.includes(i) ? 'ok' : ''}`} /> : null,
          <span key={i} className={`st ${cls}`}>
            <span className="b">{cls === 'ok' ? '✓' : i + 1}</span>
            {label}
          </span>,
        ];
      })}
    </div>
  );
}

// The team wrote to the person last: a state of its own on a big one, the
// team's; on the others, next to the one they're in.
export function StatusChip({ p }: { p: { repo: string; status: string; pr?: number | null; bug?: unknown; teamWrote?: { by: string } | null } }) {
  const w = useWords()(p.repo);
  const [cls, label] = STATUS[p.status] ?? ['idle', p.status];
  const wrote = p.teamWrote ? (
    <span className="chip idle" title={p.teamWrote.by ? `Le escribió ${p.teamWrote.by}` : undefined}>
      Respondido por el equipo
    </span>
  ) : null;
  if (wrote && p.status === 'big') return wrote;
  return (
    <>
      {
        <span className={`chip ${cls}`}>
          {p.status === 'approved' && p.pr
            ? `Aprobado · en ${w.change.a}`
            : p.status === 'fixing' && p.pr
              ? `En corrección · en ${w.change.a}`
              : p.status === 'awaiting-dev' && p.bug
                ? 'Decidir el arreglo'
                : label}
        </span>
      }
      {wrote}
    </>
  );
}

export const BugTag = ({ p }: { p: { bug: unknown } }) => (p.bug ? <span className="pd-tag">Reporte de error</span> : null);
// A prioritario still open (#430): it goes first.
export const PriorityTag = ({ p }: { p: { priority: unknown } }) => (p.priority ? <span className="pd-tag prio">Prioritario</span> : null);

// Why it can't wait, as the person chose it; a deadline, with its date.
const IMPACT: Record<string, string> = { blocks: 'Detiene el trabajo', customers: 'Afecta a clientes', deadline: 'Tiene fecha límite' };
export function impactLine(p: { impact: string; deadline?: string }): string {
  if (p.impact !== 'deadline' || !p.deadline) return IMPACT[p.impact] ?? p.impact;
  const [y, m, d] = p.deadline.split('-');
  return `${IMPACT.deadline}: ${d}/${m}/${y}`;
}

// Searching: its number (P-12 or 12), its title, who asked, its app,
// its issue and its PR. Every word has to be there, in any order.
export function matchesRequest(p: Row, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [
    `p-${p.number}`,
    p.title,
    p.person,
    p.appName,
    repoShort(p.repo),
    p.issue ? `#${p.issue}` : '',
    p.work?.key ?? '',
    p.pr ? `#${p.pr} ${p.pr}` : '',
  ]
    .join(' ')
    .toLowerCase();

  return words.every((w) => {
    // P-12, only the request; #12, its issue or PR; 12, any of them.
    const num = /^(p-|#)?(\d+)$/.exec(w);
    if (num) {
      const n = Number(num[2]);
      const request = p.number === n;
      const linked = p.issue === n || p.pr === n;
      return num[1] === 'p-' ? request : num[1] === '#' ? linked : request || linked;
    }

    return text.includes(w);
  });
}
