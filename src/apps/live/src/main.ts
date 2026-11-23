import './style.css';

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
  status: 'working' | 'done' | 'stopped' | 'failed' | 'undone';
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
  ended: { outcome: string; sha?: string; message?: string; branch?: string; reason?: 'idle' | 'closed' | 'lost'; by?: string } | null;
  closingAt: string | null;
  working: { n: number; step: string | null; steps: number; startedAt: string } | null;
  requests: Request[];
  notices: Array<{ at: string; kind: 'commit' | 'info'; text: string }>;
  files: Array<{ path: string; additions: number; deletions: number }>;
  costUsd: number;
  filesUrl: string | null;
  change: { one: string; the: string };
}

// A request this long is worth stopping and asking as a normal run.
const LONG_STEPS = 10;

const ICON = {
  min: '<svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
  side: '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>',
  pick: '<svg class="i" viewBox="0 0 24 24"><path d="M4 4l7 17 2.5-7.5L21 11z"/></svg>',
  send: '<svg class="i" viewBox="0 0 24 24" style="stroke-width:2.2"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  lock: '<svg class="i" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  ok: '<svg class="i" viewBox="0 0 24 24" style="stroke-width:2.2"><path d="M5 12l5 5 9-10"/></svg>',
};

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
  amend: false,
  message: '',
  error: '',
  sending: false,
  lost: false,
};

const root = document.getElementById('root')!;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const md = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const owner = () => ui.view?.role === 'owner';
const fmt = (ms: number) => {
  const t = Math.max(0, Math.round(ms / 1000));
  return t >= 60 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : `${t} s`;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// «a» + «el …» is «al …».
const toThe = (the: string) => (the.startsWith('el ') ? `al ${the.slice(3)}` : `a ${the}`);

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
    const res = await fetch(`/__ronin/api/${path}`, {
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
    ui.error = 'Se perdió la conexión con la sesión. Se puede volver a intentar.';
    return false;
  } finally {
    ui.sending = false;
    render();
  }
}

function listen(): void {
  const source = new EventSource('/__ronin/api/events');
  source.onmessage = (event) => {
    ui.view = JSON.parse(event.data) as View;
    ui.lost = false;
    render();
  };
  source.onerror = () => {
    // Closed: the session ended and its proxy went, or the network blinked.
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
  const sub =
    v.status === 'closed'
      ? `#${v.prNumber} · ${esc(v.branch)}`
      : owner()
        ? `#${v.prNumber} · ${esc(v.branch)} · tuya`
        : `#${v.prNumber} · de ${esc(v.owner)} · solo lectura`;
  return `<div class="hd"><span class="seal">浪人</span><div class="tt"><b>${v.status === 'closed' ? 'Sesión terminada' : 'Sesión en vivo'}</b><span>${sub}</span></div>
    <button class="ib" data-a="side" title="Pasar al otro lado">${ICON.side}</button><button class="ib" data-a="min" title="Minimizar">${ICON.min}</button></div>`;
}

function chat(v: View): string {
  const out: string[] = [];
  const shown = v.requests.length > 0 || v.notices.length > 0;
  if (!shown) {
    out.push(
      owner()
        ? `<div class="hello"><p>Pide un cambio y lo ves aquí en unos segundos. Queda sin guardar hasta que finalices la sesión: entonces va ${esc(toThe(v.change.the))}.</p>
            <p class="m">Para señalar algo de la página, usa el puntero o <kbd>E</kbd>.</p></div>`
        : `<div class="empty">${esc(v.owner)} todavía no pidió cambios.</div>`,
    );
  }
  // Requests and notices, in the order they happened.
  const items = [
    ...v.requests.map((r) => ({ at: r.startedAt, html: request(v, r) })),
    ...v.notices.map((n) => ({ at: n.at, html: `<div class="sys${n.kind === 'commit' ? ' w' : ''}">${md(n.text)}</div>` })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  out.push(...items.map((i) => i.html));
  if (ui.lost && v.status !== 'closed') out.push('<div class="sys e">Se perdió la conexión con la sesión. Reintentando…</div>');
  if (v.closingAt && v.status === 'open') {
    const left = Math.max(0, Date.parse(v.closingAt) - Date.now());
    out.push(
      `<div class="sys w"><b>Sin actividad hace un rato.</b> La sesión se cierra en <span data-until="${Date.parse(v.closingAt)}">${fmt(left)}</span>${v.files.length ? ` y lo que no guardaste queda en la rama <span class="mono">${esc(v.branch)}-vivo</span>, sin tocar ${esc(v.change.the)}` : ''}.${owner() ? '<div class="act"><button class="bt" data-a="here">Sigo aquí</button></div>' : ''}</div>`,
    );
  }

  return out.join('');
}

function request(v: View, r: Request): string {
  const me = `<div class="msg me">${r.pick ? `<div class="el">${ICON.pick}<span class="mono">${esc(r.pick.label)}</span></div>` : ''}${esc(r.text)}</div>`;
  const open = ui.openSteps.has(r.n);
  const list = (steps: string[]) =>
    steps.length ? `<div class="steps">${steps.map((s) => `<div><span class="dot sm"></span>${esc(s)}</div>`).join('')}</div>` : '';

  if (r.status === 'working') {
    const now = r.steps[r.steps.length - 1] ?? 'Leyendo el pedido';
    const before = r.steps.slice(0, -1);
    const started = Date.parse(r.startedAt);
    const long = r.steps.length >= LONG_STEPS;
    return `${me}<div class="msg ai">${open ? list(before) : ''}
      <div class="now-l"><span class="dot live"></span><span>${esc(now)}</span></div>
      <div class="meta">paso ${Math.max(1, r.steps.length)} · <span data-clock="${started}">${fmt(Date.now() - started)}</span>${before.length ? ` · <button class="lk" data-steps="${r.n}">${open ? 'ocultar pasos' : 'ver los pasos'}</button>` : ''}${owner() ? ' · <button class="lk" data-a="stop">Detener</button>' : ''}</div>
      ${long && owner() ? '<div class="sys">Va largo para un ajuste en vivo. Si es un cambio grande, puede convenir detenerlo y pedirlo como una corrida normal, con su review.</div>' : ''}</div>`;
  }

  const lastUndoable = owner() && v.status === 'open' && !v.working && r.n === lastDone(v);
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
    return `<div class="close"><p>Se pierden ${plural(n, 'archivo sin guardar', 'archivos sin guardar')} y la preview vuelve a <span class="mono">${v.base.slice(0, 7)}</span>, como está ${esc(v.change.the)}.</p></div>`;
  }
  if (n === 0) return `<div class="close"><p>No hay cambios sin guardar: la sesión se cierra sin tocar ${esc(v.change.the)}.</p></div>`;
  const moved = v.head !== v.base;
  return `<div class="close"><p>${n === 1 ? 'El archivo sin guardar se aplica' : `Los ${n} archivos sin guardar se aplican`} ${esc(toThe(v.change.the))}, en <span class="mono">${esc(v.branch)}</span>. Después siguen la review interna y el CI, y la preview se actualiza a ese commit.</p>
    <div class="how" role="radiogroup">
      <label class="opt${ui.amend ? '' : ' on'}"><input type="radio" name="how" value="new" ${ui.amend ? '' : 'checked'}><span><b>Un commit nuevo</b><span>Encima de <span class="mono">${(moved ? v.head : v.base).slice(0, 7)}</span>.${moved ? ' Es el commit nuevo de ${esc(v.change.the)}: si los cambios chocan, se avisa sin subir nada.' : ''}</span></span></label>
      <label class="opt${ui.amend ? ' on' : ''}${moved ? ' dis' : ''}"><input type="radio" name="how" value="amend" ${ui.amend ? 'checked' : ''} ${moved ? 'disabled' : ''}><span><b>Corregir el último commit</b><span>${
        moved
          ? `No se puede: ${esc(v.change.the)} tiene un commit nuevo desde que empezó la sesión.`
          : `Suma los cambios a <span class="mono">${v.base.slice(0, 7)}</span> («${esc(v.lastCommit.subject)}», de ${esc(v.lastCommit.author)}) y reescribe la rama con push forzado.`
      }</span></span></label>
    </div>
    ${ui.amend ? '<div class="sys w"><b>Push forzado:</b> quien tenga la rama en su máquina tiene que traerla de nuevo, y los comentarios de review sobre ese commit pueden quedar desactualizados.</div>' : ''}
    <label class="f">Mensaje del commit<textarea id="msg">${esc(ui.message)}</textarea></label></div>`;
}

function ended(v: View): string {
  const e = v.ended;
  if (!e) return '<div class="done"><div class="big"><span class="dot"></span>Sesión terminada</div></div>';
  if (e.outcome === 'committed' || e.outcome === 'amended') {
    return `<div class="done"><div class="big"><span class="sv">${ICON.ok}</span>Sesión finalizada</div><p>${e.outcome === 'amended' ? `El último commit ahora es <span class="mono">${e.sha?.slice(0, 7)}</span> (corregido, con push forzado)` : `Commit nuevo <span class="mono">${e.sha?.slice(0, 7)}</span>`} en #${v.prNumber}. Ahora siguen la review interna y el CI; la preview se actualiza sola a ese commit.</p></div>`;
  }
  if (e.outcome === 'empty')
    return `<div class="done"><div class="big"><span class="dot"></span>Sesión finalizada</div><p>Sin cambios: ${esc(v.change.the)} quedó como estaba.</p></div>`;
  if (e.outcome === 'kept') {
    const why = e.reason === 'idle' ? 'Se cerró por inactividad' : e.reason === 'closed' ? `La cerró ${esc(e.by ?? 'un administrador')}` : 'La sesión se cortó';
    return `<div class="done"><div class="big"><span class="dot warn"></span>${why}</div><p>Lo que estaba sin guardar quedó en la rama <span class="mono">${esc(e.branch ?? '')}</span>, sin tocar ${esc(v.change.the)}. Desde la pestaña Preview del tablero se puede retomar en una sesión nueva, aplicar o descartar.</p></div>`;
  }
  if (e.outcome === 'empty' && e.reason) {
    const why = e.reason === 'idle' ? 'Se cerró por inactividad' : e.reason === 'closed' ? `La cerró ${esc(e.by ?? 'un administrador')}` : 'La sesión se cortó';
    return `<div class="done"><div class="big"><span class="dot"></span>${why}</div><p>No había cambios sin guardar.</p></div>`;
  }
  if (e.outcome === 'discarded')
    return `<div class="done"><div class="big"><span class="dot"></span>Descartada</div><p>La preview volvió a <span class="mono">${v.base.slice(0, 7)}</span>, como está ${esc(v.change.the)}.</p></div>`;
  return `<div class="done"><div class="big"><span class="dot warn"></span>La sesión se cortó</div><p>${esc(e.message ?? 'Su proceso terminó.')} Lo que estaba sin guardar se descarta la próxima vez que se abra una sesión.</p></div>`;
}

function footer(v: View): string {
  const err = ui.error ? `<div class="err">${esc(ui.error)}</div>` : '';
  if (v.status === 'closed') return '';
  if (ui.closing) {
    const finish = ui.closing === 'finish';
    const label = finish ? (v.files.length === 0 ? 'Finalizar' : ui.amend ? 'Corregir y finalizar' : 'Hacer commit y finalizar') : 'Descartar todo';
    return `<div class="ft">${err}<div class="row"><span class="st"></span><button class="bt" data-a="back" ${ui.sending ? 'disabled' : ''}>Volver</button><button class="bt ${finish ? 'pri' : 'dan-pri'}" data-a="${finish ? 'finish-ok' : 'discard-ok'}" ${ui.sending || v.status !== 'open' ? 'disabled' : ''}>${ui.sending || v.status === 'finishing' ? (finish ? 'Subiendo…' : 'Descartando…') : label}</button></div></div>`;
  }
  const n = v.files.length;
  const see = n && v.filesUrl ? ` · <a class="lk" href="${esc(v.filesUrl)}" target="_blank" rel="noopener">Ver cambios ↗</a>` : '';
  if (!owner()) {
    return `<div class="ft"><div class="ro">${ICON.lock}<span>Solo ${esc(v.owner)} pide cambios en esta sesión. Lo que ves aquí todavía no está en ${esc(v.change.the)}.${see}</span></div></div>`;
  }
  const busy = v.working !== null || v.status !== 'open';
  return `<div class="ft">${err}
    ${ui.picked ? `<div class="att">${ICON.pick}<span class="mono">${esc(ui.picked.label)}</span><button class="x" data-a="unpick" title="Quitar">×</button></div>` : ''}
    <div class="box"><button class="ib" data-a="pick" aria-pressed="${ui.picking}" title="Elegir un elemento de la página (E)">${ICON.pick}</button><textarea id="in" rows="1" placeholder="${busy ? 'Puedes escribir el siguiente mientras trabaja' : 'Pide un cambio…'}">${esc(ui.draft)}</textarea><button class="send" data-a="send" title="Enviar (Enter)" ${busy || ui.sending || !ui.draft.trim() ? 'disabled' : ''}>${ICON.send}</button></div>
    <div class="row"><span class="st">${v.working ? '<span style="color:var(--run)">Trabajando…</span>' : n ? `<b>${n} sin guardar</b>${see}` : 'Nada sin guardar'}</span><button class="bt dan" data-a="discard" ${n && !busy ? '' : 'disabled'}>Descartar</button><button class="bt pri" data-a="finish" ${busy ? 'disabled' : ''}>Finalizar sesión</button></div>
  </div>`;
}

function pill(v: View | null): string {
  const n = v?.files.length ?? 0;
  const what = !v
    ? '<span class="m">Sesión en vivo</span>'
    : v.working
      ? '<span class="dot live"></span><span class="m">trabajando</span>'
      : v.status === 'closed'
        ? '<span class="m">sesión terminada</span>'
        : n
          ? `<span class="n">${n} sin guardar</span>`
          : `<span class="m">${owner() ? 'Pedir un cambio' : `sesión de ${esc(v.owner)}`}</span>`;
  return `<button class="pill" data-a="max"><span class="seal">浪人</span>${what}</button>`;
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
    if (send) send.disabled = ui.view?.working !== null || !ui.draft.trim();
  } else if (el.id === 'msg') ui.message = el.value;
});

document.addEventListener('change', (event) => {
  const el = event.target as HTMLInputElement;
  if (el.name !== 'how') return;
  const amend = el.value === 'amend';
  if (amend !== ui.amend) {
    ui.amend = amend;
    ui.message = defaultMessage(ui.view!, amend);
  }
  render();
});

document.addEventListener('keydown', (event) => {
  const el = event.target as HTMLElement;
  if (el.id === 'in' && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (ui.draft.trim() && !ui.view?.working && !ui.sending) void ask(ui.draft.trim(), ui.picked);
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
    case 'stop':
      void post('stop');
      return;
    case 'undo':
      void post('undo');
      return;
    case 'here':
      void post('here');
      return;
    case 'finish':
      ui.closing = 'finish';
      ui.amend = false;
      ui.message = v ? defaultMessage(v, false) : '';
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
      void post('finish', { message: ui.message, amend: ui.amend }).then((ok) => {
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

// One line per request still there; with an amend, from the last commit's message.
function defaultMessage(v: View, amend: boolean): string {
  const asked = v.requests.filter((r) => r.status !== 'undone' && r.status !== 'failed').map((r) => `- ${r.text.split('\n')[0]}`);
  const list = asked.join('\n');
  return amend ? `${v.lastCommit.subject}\n\n${list}` : `Ajustes de la sesión en vivo\n\n${list}`;
}

// The working request's clock, every second, without drawing everything again.
setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-clock]')) el.textContent = fmt(Date.now() - Number(el.dataset.clock));
  for (const el of document.querySelectorAll<HTMLElement>('[data-until]')) el.textContent = fmt(Number(el.dataset.until) - Date.now());
}, 1000);

fetch('/__ronin/api/state')
  .then((res) => (res.ok ? (res.json() as Promise<View>) : null))
  .then((view) => {
    if (view) ui.view = view;
    render();
    layout();
    listen();
  })
  .catch(() => render());
