import './style.css';
import { esc, fmt, ICON, md, ofThe, plural, toThe } from './text.js';

// The chat of a live session (#752), in an iframe over the preview: it reads
// the session as it changes (/__ronin/api/events) and asks it for things
// (/__ronin/api/…). The page around it (public/loader.js) sizes and places
// the iframe, and lets the person point at an element: they talk by
// postMessage, only with each other's own origin.

interface Pick {
  label: string;
  selector?: string;
  component?: string;
  file?: string;
}

interface Request {
  n: number;
  text: string;
  pick: Pick | null;
  // queued: a spec's prototype makes one change at a time (#931).
  status: 'queued' | 'working' | 'done' | 'stopped' | 'failed' | 'undone';
  steps: string[];
  reply: string | null;
  startedAt: string;
  endedAt: string | null;
}

interface View {
  id: string;
  prNumber: number;
  owner: string;
  role: 'owner' | 'viewer';
  branch: string;
  base: string;
  head: string;
  lastCommit: { subject: string; author: string };
  status: 'open' | 'finishing' | 'closed';
  // The preview went, or the chat's process stopped.
  ended: { outcome: string; message?: string } | null;
  working: { n: number; step: string | null; steps: number; startedAt: string } | null;
  requests: Request[];
  notices: Array<{ at: string; kind: 'commit' | 'info'; text: string }>;
  files: Array<{ path: string; additions: number; deletions: number }>;
  costUsd: number;
  filesUrl: string | null;
  change: { one: string; the: string };
  // Someone else has changes not sent on the PR: only they ask for more.
  heldBy: string | null;
  // «Ajustar en vivo» a spec's prototype (#931): no PR, each change a version.
  proto?: { n: number; issue: string; version: number };
}

// A request this long is worth stopping and asking as a normal run.
const LONG_STEPS = 10;

const ui = {
  view: null as View | null,
  open: true,
  left: false,
  draft: '',
  picked: null as Pick | null,
  picking: false,
  page: '',
  openSteps: new Set<number>(),
  closing: null as null | 'finish' | 'discard',
  message: '',
  error: '',
  sending: false,
  lost: false,
};

const root = document.getElementById('root')!;
// The chat's API: a live preview's, or a spec's prototype's (#931), said by the page around.
const API = (() => {
  const asked = new URLSearchParams(location.search).get('api') ?? '';
  return /^\/api\/spec\/[\w-]+\/prototypes\/\d+\/live$/.test(asked) ? asked : '/__ronin/api';
})();
const proto = () => ui.view?.proto ?? null;
// The prototype's version the page around shows: a newer one, and it loads again, the chat as it was.
const shownVersion = Number(new URLSearchParams(location.search).get('v') ?? '0');
const KEPT = `ronin-live:${API}`;

function newVersion(view: View): void {
  if (!view.proto || !shownVersion || view.proto.version <= shownVersion) return;
  sessionStorage.setItem(KEPT, JSON.stringify({ draft: ui.draft, open: ui.open, left: ui.left, picked: ui.picked }));
  toParent({ type: 'reload' });
}

function restore(): void {
  const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as { draft: string; open: boolean; left: boolean; picked: Pick | null } | null;
  sessionStorage.removeItem(KEPT);
  if (kept) Object.assign(ui, kept);
}
const owner = () => ui.view?.role === 'owner';

// --- talking to the page around ---

function toParent(message: Record<string, unknown>): void {
  window.parent.postMessage({ ronin: true, ...message }, location.origin);
}

function layout(): void {
  toParent({ type: 'layout', open: ui.open, left: ui.left });
}

window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || !event.data?.ronin) return;
  const data = event.data as { type: string; pick?: Pick; page?: string };
  if (data.type === 'picked' && data.pick) {
    ui.picked = data.pick;
    ui.picking = false;
    ui.open = true;
    layout();
    render({ focus: true });
  } else if (data.type === 'pick-cancel') {
    ui.picking = false;
    render();
  } else if (data.type === 'page' && data.page) {
    ui.page = data.page;
  } else if (data.type === 'toggle-pick' && owner() && ui.view?.status === 'open') {
    togglePick();
  }
});

function togglePick(): void {
  ui.picking = !ui.picking;
  toParent({ type: ui.picking ? 'pick-start' : 'pick-stop' });
  render();
}

// --- talking to the session ---

async function post(path: string, body: Record<string, unknown> = {}): Promise<boolean> {
  ui.error = '';
  ui.sending = true;
  render();
  try {
    const res = await fetch(`${API}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ronin-Live': '1' },
      body: JSON.stringify(body),
    });
    const out = (await res.json().catch(() => ({}))) as View & { error?: string };
    if (!res.ok) {
      ui.error = out.error ?? 'No se pudo. Se puede volver a intentar.';
      return false;
    }
    ui.view = out;
    return true;
  } catch {
    ui.error = 'Se perdió la conexión con el chat. Se puede volver a intentar.';
    return false;
  } finally {
    ui.sending = false;
    render();
  }
}

function listen(): void {
  const source = new EventSource(`${API}/events`);
  source.onmessage = (event) => {
    ui.view = JSON.parse(event.data) as View;
    ui.lost = false;
    newVersion(ui.view);
    render();
  };
  source.onerror = () => {
    // Closed: the preview went and the proxy with it, or the network blinked.
    if (ui.view?.status === 'closed') source.close();
    else ui.lost = true;
    render();
  };
}

async function ask(text: string, pick: Pick | null): Promise<void> {
  const draft = ui.draft;
  ui.draft = '';
  ui.picked = null;
  if (!(await post('ask', { text, pick, page: ui.page }))) {
    ui.draft = draft;
    ui.picked = pick;
    render();
  }
}

// --- drawing ---

function header(v: View): string {
  if (v.proto) return protoHeader(v, v.proto);
  const sub =
    v.status === 'closed'
      ? `#${v.prNumber} · ${esc(v.branch)}`
      : owner()
        ? `#${v.prNumber} · ${esc(v.branch)}`
        : `#${v.prNumber} · ${esc(v.branch)} · solo lectura`;
  return `<div class="hd"><span class="seal">浪人</span><div class="tt"><b>${v.status === 'closed' ? 'Chat cerrado' : 'Cambios con ronin'}</b><span>${sub}</span></div>
    <button class="ib" data-a="side" title="Pasar al otro lado">${ICON.side}</button><button class="ib" data-a="min" title="Minimizar">${ICON.min}</button></div>`;
}

function protoHeader(v: View, p: NonNullable<View['proto']>): string {
  const sub = `spec de ${esc(p.issue)} · v${p.version}${owner() || v.status === 'closed' ? '' : ' · solo lectura'}`;

  return `<div class="hd"><span class="seal">浪人</span><div class="tt"><b>Prototipo ${p.n}</b><span>${sub}</span></div>
    <button class="ib" data-a="side" title="Pasar al otro lado">${ICON.side}</button><button class="ib" data-a="min" title="Minimizar">${ICON.min}</button></div>`;
}

function chat(v: View): string {
  const out: string[] = [];
  const shown = v.requests.length > 0 || v.notices.length > 0;
  if (!shown) {
    out.push(
      owner() && v.proto
        ? `<div class="hello"><p>Pide un cambio y lo ves aquí en unos segundos. Cada cambio es una versión nueva del prototipo, y la conversación del spec la ve.</p>
            <p class="m">Para señalar algo de la página, usa el puntero o <kbd>E</kbd>.</p></div>`
        : owner()
          ? `<div class="hello"><p>Pide un cambio y lo ves aquí en unos segundos. ronin lo hace en el taller ${esc(ofThe(v.change.the))} y queda sin enviar hasta que lo envíes: entonces va ${esc(toThe(v.change.the))}.</p>
            <p class="m">Para señalar algo de la página, usa el puntero o <kbd>E</kbd>.</p></div>`
          : `<div class="empty">Todavía nadie pidió cambios en ${v.proto ? 'este prototipo' : 'esta preview'}.</div>`,
    );
  }
  // Requests and notices, in the order they happened.
  const items = [
    ...v.requests.map((r) => ({ at: r.startedAt, html: request(v, r) })),
    ...v.notices.map((n) => ({ at: n.at, html: `<div class="sys${n.kind === 'commit' ? ' w' : ''}">${md(n.text)}</div>` })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  out.push(...items.map((i) => i.html));
  if (ui.lost && v.status !== 'closed') out.push('<div class="sys e">Se perdió la conexión con el chat. Reintentando…</div>');

  return out.join('');
}

function request(v: View, r: Request): string {
  const me = `<div class="msg me">${r.pick ? `<div class="el">${ICON.pick}<span class="mono">${esc(r.pick.label)}</span></div>` : ''}${esc(r.text)}</div>`;
  const open = ui.openSteps.has(r.n);
  const list = (steps: string[]) =>
    steps.length ? `<div class="steps">${steps.map((s) => `<div><span class="dot sm"></span>${esc(s)}</div>`).join('')}</div>` : '';

  if (r.status === 'queued') return `${me}<div class="msg ai"><div class="meta"><span class="dot sm"></span>en cola: va cuando termine el anterior</div></div>`;
  if (r.status === 'working') {
    const now = r.steps[r.steps.length - 1] ?? 'Leyendo el pedido';
    const before = r.steps.slice(0, -1);
    const started = Date.parse(r.startedAt);
    const long = r.steps.length >= LONG_STEPS;
    return `${me}<div class="msg ai">${open ? list(before) : ''}
      <div class="now-l"><span class="dot live"></span><span>${esc(now)}</span></div>
      <div class="meta">paso ${Math.max(1, r.steps.length)} · <span data-clock="${started}">${fmt(Date.now() - started)}</span>${before.length ? ` · <button class="lk" data-steps="${r.n}">${open ? 'ocultar pasos' : 'ver los pasos'}</button>` : ''}</div>
      ${long && owner() ? '<div class="sys">Va largo para un ajuste en vivo. Si es un cambio grande, puede convenir pedirlo como una corrida normal, con su review.</div>' : ''}</div>`;
  }

  const lastUndoable = !v.proto && owner() && !v.heldBy && v.status === 'open' && !v.working && r.n === lastDone(v);
  const steps = r.steps.length ? `<button class="lk" data-steps="${r.n}">${plural(r.steps.length, 'paso', 'pasos')} ${open ? '▾' : '▸'}</button>` : '';
  const took = r.endedAt ? fmt(Date.parse(r.endedAt) - Date.parse(r.startedAt)) : '';
  const [dot, status, reply] =
    r.status === 'undone'
      ? ['', 'deshecho', r.reply ? md(r.reply) : '']
      : r.status === 'stopped'
        ? [
            'warn',
            `detenido en el paso ${Math.max(1, r.steps.length)}`,
            'Me detuve. Lo que alcancé a editar quedó sin guardar en la página; puedes deshacerlo o seguir desde ahí.',
          ]
        : r.status === 'failed'
          ? ['crit', 'no se pudo', r.reply ? esc(r.reply) : 'El agente no pudo con este pedido.']
          : ['ok', `en la página · ${took}`, r.reply ? md(r.reply) : 'Listo.'];
  const meta = [`<span class="dot sm ${dot}"></span>${status}`, steps, lastUndoable ? '<button class="lk" data-a="undo">Deshacer</button>' : '']
    .filter(Boolean)
    .join(' · ');

  return `${me}<div class="msg ai"><div class="reply${r.status === 'undone' ? ' off' : ''}">${reply}</div><div class="meta">${meta}</div>${open ? list(r.steps) : ''}</div>`;
}

// The last request whose changes are still there: the one Deshacer undoes.
function lastDone(v: View): number | null {
  const r = [...v.requests].reverse().find((x) => x.status !== 'undone' && x.status !== 'working');
  return r?.n ?? null;
}

function closing(v: View): string {
  const n = v.files.length;
  if (ui.closing === 'discard') {
    return `<div class="close"><p>Se descartan los cambios sin enviar y la preview vuelve a <span class="mono">${v.base.slice(0, 7)}</span>, como está ${esc(v.change.the)}.</p></div>`;
  }
  return `<div class="close"><p>${n === 1 ? 'El archivo cambiado va' : `Los ${n} archivos cambiados van`} ${esc(toThe(v.change.the))}, en un commit en <span class="mono">${esc(v.branch)}</span>. Si alguien subió otro mientras tanto, va encima; si chocan, se avisa sin subir nada. Después siguen la review interna y el CI.</p>
    <label class="f">Mensaje del commit<textarea id="msg">${esc(ui.message)}</textarea></label></div>`;
}

function ended(v: View): string {
  const pending = v.files.length
    ? ` Los cambios sin enviar siguen en ${esc(v.change.the)}: se envían o se descartan desde el tablero, en Archivos o en la pestaña Preview.`
    : '';

  return `<div class="done"><div class="big"><span class="dot"></span>Chat cerrado</div><p>${esc(v.ended?.message ?? 'La preview ya no está arriba.')}${pending}</p></div>`;
}

function footer(v: View): string {
  const err = ui.error ? `<div class="err">${esc(ui.error)}</div>` : '';
  if (v.status === 'closed') return '';
  if (ui.closing) {
    const finish = ui.closing === 'finish';
    const label = finish ? 'Enviar' : 'Descartar todo';
    return `<div class="ft">${err}<div class="row"><span class="st"></span><button class="bt" data-a="back" ${ui.sending ? 'disabled' : ''}>Volver</button><button class="bt ${finish ? 'pri' : 'dan-pri'}" data-a="${finish ? 'finish-ok' : 'discard-ok'}" ${ui.sending || v.status !== 'open' ? 'disabled' : ''}>${ui.sending ? (finish ? 'Enviando…' : 'Descartando…') : label}</button></div></div>`;
  }
  const n = v.files.length;
  const see = n && v.filesUrl ? ` · <a class="lk" href="${esc(v.filesUrl)}" target="_blank" rel="noopener">Ver cambios ↗</a>` : '';
  if (!owner()) {
    return `<div class="ft"><div class="ro">${ICON.lock}<span>Pedir cambios es de quien puede escribir en el repositorio. Lo que ves aquí puede no estar todavía en ${esc(v.change.the)}.${see}</span></div></div>`;
  }
  if (v.heldBy) {
    return `<div class="ft"><div class="ro">${ICON.lock}<span>${esc(v.heldBy)} tiene cambios sin enviar en ${esc(v.change.the)}: hasta que los envíe o los descarte, solo esa persona pide cambios.${see}</span></div></div>`;
  }
  if (v.proto) return protoFooter(v, err);
  const busy = v.working !== null || v.status !== 'open';
  return `<div class="ft">${err}
    ${ui.picked ? `<div class="att">${ICON.pick}<span class="mono">${esc(ui.picked.label)}</span><button class="x" data-a="unpick" title="Quitar">×</button></div>` : ''}
    <div class="box"><button class="ib" data-a="pick" aria-pressed="${ui.picking}" title="Elegir un elemento de la página (E)">${ICON.pick}</button><textarea id="in" rows="1" placeholder="${busy ? 'Puedes escribir el siguiente mientras trabaja' : 'Pide un cambio…'}">${esc(ui.draft)}</textarea><button class="send" data-a="send" title="Enviar (Enter)" ${busy || ui.sending || !ui.draft.trim() ? 'disabled' : ''}>${ICON.send}</button></div>
    <div class="row"><span class="st">${v.working ? '<span style="color:var(--run)">Trabajando…</span>' : n ? `<b>${plural(n, 'archivo sin enviar', 'archivos sin enviar')}</b>${see}` : 'Nada sin enviar'}</span><button class="bt dan" data-a="discard" ${n && !busy ? '' : 'disabled'}>Descartar</button><button class="bt pri" data-a="finish" ${n && !busy ? '' : 'disabled'}>Enviar…</button></div>
  </div>`;
}

// A prototype's: a change while another is on its way waits its turn, and each one is saved as it comes.
function protoFooter(v: View, err: string): string {
  return `<div class="ft">${err}
    ${ui.picked ? `<div class="att">${ICON.pick}<span class="mono">${esc(ui.picked.label)}</span><button class="x" data-a="unpick" title="Quitar">×</button></div>` : ''}
    <div class="box"><button class="ib" data-a="pick" aria-pressed="${ui.picking}" title="Elegir un elemento de la página (E)">${ICON.pick}</button><textarea id="in" rows="1" placeholder="${v.working ? 'Escribe el siguiente: va cuando termine este' : 'Pide un cambio…'}">${esc(ui.draft)}</textarea><button class="send" data-a="send" title="Enviar (Enter)" ${ui.sending || !ui.draft.trim() ? 'disabled' : ''}>${ICON.send}</button></div>
    <div class="row"><span class="st">${v.working ? '<span style="color:var(--run)">Trabajando…</span>' : 'Cada cambio se guarda solo'}</span><button class="bt" data-a="back-spec">Volver al spec</button></div>
  </div>`;
}

// Minimized: only ronin's seal, with what's going on as a mark on it (a
// spinner while it works, how many files aren't sent) and said in its title.
function pill(v: View | null): string {
  const n = v?.files.length ?? 0;
  const say = !v
    ? 'Cambios con ronin'
    : v.working
      ? 'ronin está trabajando'
      : v.status === 'closed'
        ? 'Chat cerrado'
        : n
          ? plural(n, 'archivo sin enviar', 'archivos sin enviar')
          : owner()
            ? 'Pedir un cambio a ronin'
            : 'Cambios con ronin';
  const mark = v?.working ? '<span class="dot live"></span>' : n && v?.status !== 'closed' ? `<span class="bd">${n}</span>` : '';

  return `<button class="pill" data-a="max" title="${say}" aria-label="${say}"><span class="seal">浪人</span>${mark}</button>`;
}

function render(opts: { focus?: boolean } = {}): void {
  const v = ui.view;
  const hadFocus = document.activeElement?.id;
  const body = document.querySelector('.body');
  const scrolledUp = body ? body.scrollHeight - body.scrollTop - body.clientHeight > 40 : false;
  const scroll = body?.scrollTop ?? 0;

  if (!ui.open || !v) {
    root.innerHTML = pill(v);
    return;
  }
  const main = v.status === 'closed' ? ended(v) : ui.closing ? closing(v) : chat(v);
  root.innerHTML = `<div class="pn">${header(v)}<div class="body">${main}</div>${footer(v)}</div>`;

  const nb = document.querySelector('.body')!;
  nb.scrollTop = ui.closing || scrolledUp ? scroll : nb.scrollHeight;
  const input = document.getElementById('in') as HTMLTextAreaElement | null;
  if (input) grow(input);
  const focus = opts.focus ? 'in' : hadFocus;
  const el = focus ? (document.getElementById(focus) as HTMLTextAreaElement | null) : null;
  if (el) {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }
}

function grow(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

// --- what the person does ---

document.addEventListener('input', (event) => {
  const el = event.target as HTMLTextAreaElement;
  if (el.id === 'in') {
    ui.draft = el.value;
    grow(el);
    const send = document.querySelector<HTMLButtonElement>('.send');
    if (send) send.disabled = (!proto() && ui.view?.working !== null) || !ui.draft.trim();
  } else if (el.id === 'msg') ui.message = el.value;
});

document.addEventListener('keydown', (event) => {
  const el = event.target as HTMLElement;
  if (el.id === 'in' && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (ui.draft.trim() && (proto() || !ui.view?.working) && !ui.sending) void ask(ui.draft.trim(), ui.picked);
    return;
  }
  if (event.key === 'Escape' && ui.picking) togglePick();
  if (event.key.toLowerCase() === 'e' && !/INPUT|TEXTAREA/.test(el.tagName) && owner() && ui.view?.status === 'open') togglePick();
});

document.addEventListener('click', (event) => {
  const b = (event.target as HTMLElement).closest('button');
  if (!b) return;
  const v = ui.view;
  if (b.dataset.steps) {
    const n = Number(b.dataset.steps);
    if (ui.openSteps.has(n)) ui.openSteps.delete(n);
    else ui.openSteps.add(n);
    render();
    return;
  }
  switch (b.dataset.a) {
    case 'min':
      ui.open = false;
      layout();
      break;
    case 'max':
      ui.open = true;
      layout();
      break;
    case 'side':
      ui.left = !ui.left;
      layout();
      break;
    case 'pick':
      togglePick();
      return;
    case 'unpick':
      ui.picked = null;
      break;
    case 'send':
      if (ui.draft.trim()) void ask(ui.draft.trim(), ui.picked);
      return;
    case 'back-spec':
      toParent({ type: 'back-spec' });
      return;
    case 'undo':
      void post('undo');
      return;
    case 'finish':
      ui.closing = 'finish';
      ui.message = v ? defaultMessage(v) : '';
      ui.error = '';
      break;
    case 'discard':
      ui.closing = 'discard';
      ui.error = '';
      break;
    case 'back':
      ui.closing = null;
      ui.error = '';
      break;
    case 'finish-ok':
      void post('finish', { message: ui.message }).then((ok) => {
        if (ok) ui.closing = null;
        render();
      });
      return;
    case 'discard-ok':
      void post('discard').then((ok) => {
        if (ok) ui.closing = null;
        render();
      });
      return;
    default:
      return;
  }
  render();
});

// One line per request still there, under a title; the request itself when it's one.
function defaultMessage(v: View): string {
  const asked = v.requests.filter((r) => r.status !== 'undone' && r.status !== 'failed').map((r) => r.text.split('\n')[0]!);
  if (asked.length === 1) return asked[0]!;

  return `Cambios pedidos desde la preview\n\n${asked.map((a) => `- ${a}`).join('\n')}`;
}

// The working request's clock, every second, without drawing everything again.
setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-clock]')) el.textContent = fmt(Date.now() - Number(el.dataset.clock));
  for (const el of document.querySelectorAll<HTMLElement>('[data-until]')) el.textContent = fmt(Number(el.dataset.until) - Date.now());
}, 1000);

fetch(`${API}/state`)
  .then((res) => (res.ok ? (res.json() as Promise<View>) : null))
  .then((view) => {
    if (view) ui.view = view;
    restore();
    render();
    layout();
    listen();
  })
  .catch(() => render());
