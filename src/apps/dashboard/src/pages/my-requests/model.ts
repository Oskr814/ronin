import type { AskApp, AskMessage, Detail, Row } from './api.js';

// What the pages of the role Pedidos (#1467) say of a request: its state,
// what it's at and what was agreed, in the words of the person who asked.

export const STATUS: Record<string, [string, string]> = {
  thinking: ['run', 'Leyendo tu pedido'],
  asking: ['warn', 'Te toca responder'],
  interviewing: ['warn', 'Te toca responder'],
  confirming: ['warn', 'Te toca confirmar'],
  answered: ['idle', 'Respondido'],
  minor: ['run', 'Armando el prototipo'],
  proposed: ['warn', 'Te toca decidir'],
  reproducing: ['run', 'Reproduciendo el error'],
  'awaiting-dev': ['run', 'Lo revisa el equipo'],
  approved: ['run', 'En desarrollo'],
  fixing: ['run', 'En corrección'],
  big: ['run', 'Lo define el equipo'],
  done: ['ok', 'Listo'],
  resolved: ['ok', 'Resuelto'],
  declined: ['idle', 'No se hará'],
  cancelled: ['idle', 'Cancelado'],
};

// How far it is with the team, once somebody took it: over its state.
type Advanced = Pick<Row, 'status' | 'advance'>;
const ADVANCE: Record<NonNullable<Row['advance']>['state'], [string, string]> = {
  working: ['run', 'En desarrollo'],
  review: ['run', 'En revisión'],
  merged: ['run', 'Por publicar'],
  live: ['ok', 'Publicado'],
  ended: ['ok', 'Listo'],
};
function advanceState({ status, advance }: Advanced): [string, string] | null {
  if (!advance) return null;
  if (advance.state === 'working' && status === 'fixing') return ['run', 'En corrección'];

  const [cls, label] = ADVANCE[advance.state];

  return [cls, advance.state === 'working' && advance.parts ? `${label}, ${advance.parts.done} de ${advance.parts.total}` : label];
}

// `stopped`: they stopped the answer, and nothing was said since.
export const statusOf = (r: Advanced & { stopped?: boolean }): [string, string] =>
  r.stopped ? ['warn', 'Detenido'] : (advanceState(r) ?? STATUS[r.status] ?? ['idle', r.status]);

// Another person's (#1467): the same states, without anything for whoever reads it.
const OTHERS: Record<string, [string, string]> = {
  thinking: ['run', 'Leyendo el pedido'],
  asking: ['idle', 'Falta un detalle'],
  interviewing: ['idle', 'Falta un detalle'],
  confirming: ['idle', 'Por confirmar'],
  proposed: ['idle', 'Por decidir'],
};
export const stateOf = (r: Pick<Row, 'status' | 'stopped' | 'asker' | 'replyToTeam' | 'advance'>): [string, string] => {
  if (r.asker) return OTHERS[r.status] ?? statusOf(r);

  return r.replyToTeam ? ['warn', 'El equipo te escribió'] : statusOf(r);
};
export const otherState = (r: Advanced): string => (OTHERS[r.status] ?? statusOf(r))[1];

// Waiting for them, and with nothing left to do.
export const MINE = ['asking', 'interviewing', 'confirming', 'proposed'];
const CLOSED = ['answered', 'done', 'resolved', 'declined', 'cancelled'];
// Approved and not in the application yet, it isn't over.
export const isClosed = (r: Advanced): boolean => CLOSED.includes(r.status) && r.advance?.state !== 'merged';
// Being made: what goes round says it.
export const isWorked = (r: Pick<Row, 'advance'>): boolean => r.advance?.state === 'working';

export type Filter = 'pend' | 'mine' | 'cerrados' | 'todos';
export const FILTERS: Array<[Filter, string]> = [
  ['pend', 'Pendientes'],
  ['mine', 'Te toca a ti'],
  ['cerrados', 'Cerrados'],
  ['todos', 'Todos'],
];
// Searching: its number (P-12 or 12), its title and its application. Every
// word has to be there, in any order, with or without accents.
export function matches(q: string, r: Pick<Row, 'number' | 'title' | 'appName'>): boolean {
  const text = plain(`${r.title} ${r.appName}`);

  return plain(q.replace(/\bp-(?=\d)/gi, '#'))
    .trim()
    .split(' ')
    .filter(Boolean)
    .every((word) => text.includes(word) || word === String(r.number));
}

export function inFilter(filter: Filter, r: Advanced): boolean {
  if (filter === 'todos') return true;
  if (filter === 'mine') return MINE.includes(r.status);

  return isClosed(r) === (filter === 'cerrados');
}

// The six steps, which one it's on and how.
export interface Stage {
  cur: number;
  tone: string;
  labels: string[];
  busy: boolean;
}
const ADVANCED = { working: 4, review: 4, merged: 5, live: 6, ended: 6 };
export function stageOf(r: Pick<Row, 'status' | 'kind' | 'worded' | 'advance'>): Stage {
  const shown = r.kind === 'error' ? 'Reproducción' : r.kind === 'big' ? 'Lo acordado' : r.worded ? 'Propuesta' : 'Prototipo';
  const labels = ['Pedido', 'Detalles', shown, 'Equipo', 'Desarrollo', 'Publicado'];
  const at: Record<string, number> = {
    confirming: 2,
    minor: 2,
    proposed: 2,
    reproducing: 2,
    'awaiting-dev': 3,
    big: 3,
    declined: 3,
    approved: 4,
    fixing: 4,
    done: 6,
    resolved: 6,
  };

  const cur = r.advance ? ADVANCED[r.advance.state] : (at[r.status] ?? 1);

  return { cur, tone: r.status === 'declined' ? 'crit' : statusOf(r)[0], labels, busy: isWorked(r) };
}

// The questions on screen: the last message's with some, while it waits for them.
export const openQuestions = (d: Pick<Detail, 'status' | 'messages'>): NonNullable<AskMessage['questions']> =>
  d.status === 'interviewing' ? (d.messages.filter((m) => m.from === 'ronin').at(-1)?.questions ?? []) : [];

export const summaryRows = (u: NonNullable<AskMessage['understood']>): Array<[string, string]> => [
  ...u.decisions.map((x): [string, string] => [x.topic, x.decision]),
  ...(u.team.length ? [['Lo decide el equipo', u.team.join(' · ')] as [string, string]] : []),
  ...(u.out.length ? [['Queda fuera', u.out.join(' · ')] as [string, string]] : []),
];

// What was agreed: the last summary, or, without one, the answers given.
export function agreed(d: Pick<Detail, 'messages'>): Array<[string, string]> {
  const summary = d.messages.filter((m) => m.understood).at(-1)?.understood;
  if (summary) return summaryRows(summary);

  return d.messages.flatMap((m) => (m.answers ?? []).map((a): [string, string] => [a.question, a.unsure ? 'Lo decide el equipo' : a.answer]));
}

const HISTORY: Record<Detail['history'][number]['step'], string> = {
  opened: 'Abriste el pedido',
  answered: 'Respondiste las preguntas',
  confirmed: 'Confirmaste lo acordado',
  skipped: 'Lo enviaste al equipo sin responder',
  proposed: 'El prototipo quedó listo',
  reproduced: 'Se reprodujo el error',
  approved: 'Lo aprobaste',
  passed: 'Lo pasaste al equipo',
  redirected: 'El equipo propuso otra forma de hacerlo',
  accepted: 'El equipo aprobó el pedido',
  started: 'Empezó el desarrollo',
  reviewing: 'El cambio está hecho y pasó a revisión',
  done: 'El equipo aprobó el cambio',
  resolved: 'El equipo lo resolvió',
  declined: 'El equipo decidió no hacerlo',
  cancelled: 'Se canceló',
  deployed: 'Llegó a la aplicación',
};
const OTHERS_HISTORY: Partial<typeof HISTORY> = {
  opened: 'Se abrió el pedido',
  answered: 'Se respondieron las preguntas',
  confirmed: 'Se confirmó lo acordado',
  skipped: 'Pasó al equipo sin responder',
  approved: 'Se aprobó',
  passed: 'Pasó al equipo',
};
export const historyText = (step: Detail['history'][number]['step'], others = false) => (others && OTHERS_HISTORY[step]) || HISTORY[step];

const plain = (text: string) =>
  ` ${text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;

// The application a new request is for: the only one they have, or the only
// one its text names. Null: it has to be asked.
export function appFor(text: string, apps: AskApp[]): AskApp | null {
  if (apps.length === 1) return apps[0]!;

  const said = plain(text);
  const named = apps.filter((a) => said.includes(plain(a.name)));

  return named.length === 1 ? named[0]! : null;
}
export const appKey = (a: AskApp) => `${a.repo}:${a.app}`;

export const hhmm = (iso: string) => new Date(iso).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
