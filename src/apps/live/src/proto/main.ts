import { fromParent, keptLayout, showLayout, toParent } from '../frame.js';
import { esc, fmt, ICON, isHideShortcut, md, plural } from '../text.js';
import { pill } from './pill.js';
import type { Pick, Request, View } from './types.js';

// «Ajustar en vivo» a spec's prototype (#931), in an iframe over the
// prototype: the spec's conversation, not a PR's, so it isn't the chat of a
// live preview (chat/). It reads the prototype's changes as they come
// (<api>/events) and asks for one (<api>/ask). Each change is a new version
// of the prototype; a newer one, and the page around loads again.

const ui = {
  view: null as View | null,
  // Minimized until the person opens it: the prototype is what they came to see.
  open: false,
  left: false,
  draft: '',
  picked: null as Pick | null,
  picking: false,
  openSteps: new Set<number>(),
  error: '',
  sending: false,
  lost: false,
};

let API = '';
const root = () => document.getElementById('root')!;
// The prototype's version the page around shows.
const shownVersion = Number(new URLSearchParams(location.search).get('v') ?? '0');
const kept = () => `ronin-live:${API}`;
const layoutKey = () => `ronin-live-layout:${API}`;
const owner = () => ui.view?.role === 'owner';

function newVersion(view: View): void {
  if (!shownVersion || view.proto.version <= shownVersion) return;

  sessionStorage.setItem(kept(), JSON.stringify({ draft: ui.draft, open: ui.open, left: ui.left, picked: ui.picked }));
  toParent({ type: 'reload' });
}

function restore(): void {
  const was = JSON.parse(sessionStorage.getItem(kept()) ?? 'null') as { draft: string; open: boolean; left: boolean; picked: Pick | null } | null;
  sessionStorage.removeItem(kept());
  if (was) Object.assign(ui, was);
}

const layout = () => showLayout(layoutKey(), { open: ui.open, left: ui.left });

function togglePick(): void {
  ui.picking = !ui.picking;
  toParent({ type: ui.picking ? 'pick-start' : 'pick-stop' });
  render();
}

// --- talking to the prototype ---

async function ask(text: string, pick: Pick | null): Promise<void> {
  const draft = ui.draft;
  ui.draft = '';
  ui.picked = null;
  ui.error = '';
  ui.sending = true;
  render();
  try {
    const res = await fetch(`${API}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ronin-Live': '1' },
      body: JSON.stringify({ text, pick }),
    });
    const out = (await res.json().catch(() => ({}))) as View & { error?: string };
    if (res.ok) ui.view = out;
    else {
      ui.error = out.error ?? 'No se pudo. Se puede volver a intentar.';
      ui.draft = draft;
      ui.picked = pick;
    }
  } catch {
    ui.error = 'Se perdió la conexión con el chat. Se puede volver a intentar.';
    ui.draft = draft;
    ui.picked = pick;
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
    if (ui.view?.status === 'closed') source.close();
    else ui.lost = true;
    render();
  };
}

// --- drawing ---

const HIDE_HINT = 'Para ocultar el chat, o volver a mostrarlo, <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>R</kbd>.';

function header(v: View): string {
  const sub = `spec de ${esc(v.proto.issue)} · v${v.proto.version}${owner() || v.status === 'closed' ? '' : ' · solo lectura'}`;

  return `<div class="hd"><span class="seal">浪人</span><div class="tt"><b>Prototipo ${v.proto.n}</b><span>${sub}</span></div>
    <button class="ib" data-a="side" title="Pasar al otro lado">${ICON.side}</button><button class="ib" data-a="min" title="Minimizar">${ICON.min}</button></div>`;
}

function chat(v: View): string {
  const out: string[] = [];
  if (!v.requests.length) {
    out.push(
      owner()
        ? `<div class="hello"><p>Pide un cambio y lo ves aquí en unos segundos. Cada cambio es una versión nueva del prototipo, y la conversación del spec la ve.</p>
            <p class="m">Para señalar algo de la página, usa el puntero o <kbd>E</kbd>. ${HIDE_HINT}</p></div>`
        : '<div class="empty">Todavía nadie pidió cambios en este prototipo.</div>',
    );
  }
  out.push(...v.requests.map((r) => request(r)));
  if (ui.lost && v.status !== 'closed') out.push('<div class="sys e">Se perdió la conexión con el chat. Reintentando…</div>');

  return out.join('');
}

function request(r: Request): string {
  const me = `<div class="msg me">${r.pick ? `<div class="el">${ICON.pick}<span class="mono">${esc(r.pick.label)}</span></div>` : ''}${esc(r.text)}</div>`;
  const open = ui.openSteps.has(r.n);
  const list = (steps: string[]) =>
    steps.length ? `<div class="steps">${steps.map((s) => `<div><span class="dot sm"></span>${esc(s)}</div>`).join('')}</div>` : '';

  if (r.status === 'queued') return `${me}<div class="msg ai"><div class="meta"><span class="dot sm"></span>en cola: va cuando termine el anterior</div></div>`;
  if (r.status === 'working') {
    const started = Date.parse(r.startedAt);

    return `${me}<div class="msg ai"><div class="now-l"><span class="dot live"></span><span>${esc(r.steps.at(-1) ?? 'Leyendo el pedido')}</span></div>
      <div class="meta">paso ${Math.max(1, r.steps.length)} · <span data-clock="${started}">${fmt(Date.now() - started)}</span></div></div>`;
  }

  const steps = r.steps.length ? `<button class="lk" data-steps="${r.n}">${plural(r.steps.length, 'paso', 'pasos')} ${open ? '▾' : '▸'}</button>` : '';
  const took = r.endedAt ? fmt(Date.parse(r.endedAt) - Date.parse(r.startedAt)) : '';
  const [dot, status, reply] =
    r.status === 'failed'
      ? ['crit', 'no se pudo', r.reply ? esc(r.reply) : 'El agente no pudo con este pedido.']
      : ['ok', `en la página · ${took}`, r.reply ? md(r.reply) : 'Listo.'];
  const meta = [`<span class="dot sm ${dot}"></span>${status}`, steps].filter(Boolean).join(' · ');

  return `${me}<div class="msg ai"><div class="reply">${reply}</div><div class="meta">${meta}</div>${open ? list(r.steps) : ''}</div>`;
}

function ended(v: View): string {
  return `<div class="done"><div class="big"><span class="dot"></span>Chat cerrado</div><p>${esc(v.ended?.message ?? 'Este spec ya terminó.')}</p></div>`;
}

// A change while another is on its way waits its turn, and each one is saved as it comes.
function footer(v: View): string {
  if (v.status === 'closed') return '';
  if (!owner())
    return `<div class="ft"><div class="ro">${ICON.lock}<span>Pedir cambios al prototipo es de quien puede escribir en el repositorio.</span></div></div>`;

  const err = ui.error ? `<div class="err">${esc(ui.error)}</div>` : '';

  return `<div class="ft">${err}
    ${ui.picked ? `<div class="att">${ICON.pick}<span class="mono">${esc(ui.picked.label)}</span><button class="x" data-a="unpick" title="Quitar">×</button></div>` : ''}
    <div class="box"><button class="ib" data-a="pick" aria-pressed="${ui.picking}" title="Elegir un elemento de la página (E)">${ICON.pick}</button><textarea id="in" rows="1" placeholder="${v.working ? 'Escribe el siguiente: va cuando termine este' : 'Pide un cambio…'}">${esc(ui.draft)}</textarea><button class="send" data-a="send" title="Enviar (Enter)" ${ui.sending || !ui.draft.trim() ? 'disabled' : ''}>${ICON.send}</button></div>
    <div class="row"><span class="st">${v.working ? '<span style="color:var(--run)">Trabajando…</span>' : 'Cada cambio se guarda solo'}</span><button class="bt" data-a="back-spec">Volver al spec</button></div>
  </div>`;
}

function render(opts: { focus?: boolean } = {}): void {
  const v = ui.view;
  const hadFocus = document.activeElement?.id;
  const body = document.querySelector('.pn > .body');
  const scrolledUp = body ? body.scrollHeight - body.scrollTop - body.clientHeight > 40 : false;
  const scroll = body?.scrollTop ?? 0;

  if (!ui.open || !v) {
    root().innerHTML = pill(v, owner());
    return;
  }

  root().innerHTML = `<div class="pn">${header(v)}<div class="body">${v.status === 'closed' ? ended(v) : chat(v)}</div>${footer(v)}</div>`;
  const nb = document.querySelector('.pn > .body')!;
  nb.scrollTop = scrolledUp ? scroll : nb.scrollHeight;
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

function listenToPerson(): void {
  fromParent((data) => {
    if (data.type === 'picked' && data.pick) {
      ui.picked = data.pick;
      ui.picking = false;
      ui.open = true;
      layout();
      render({ focus: true });
    } else if (data.type === 'pick-cancel') {
      ui.picking = false;
      render();
    } else if (data.type === 'toggle-pick' && owner() && ui.view?.status === 'open') {
      togglePick();
    }
  });

  document.addEventListener('input', (event) => {
    const el = event.target as HTMLTextAreaElement;
    if (el.id !== 'in') return;

    ui.draft = el.value;
    grow(el);
    const send = document.querySelector<HTMLButtonElement>('.send');
    if (send) send.disabled = !ui.draft.trim();
  });

  document.addEventListener('keydown', (event) => {
    const el = event.target as HTMLElement;
    if (isHideShortcut(event)) {
      // The page around hides the frame; from here, it only hears it.
      event.preventDefault();
      toParent({ type: 'toggle-hidden' });
      return;
    }
    if (el.id === 'in' && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (ui.draft.trim() && !ui.sending) void ask(ui.draft.trim(), ui.picked);
      return;
    }
    if (event.key === 'Escape' && ui.picking) togglePick();
    if (event.key.toLowerCase() === 'e' && !/INPUT|TEXTAREA/.test(el.tagName) && owner() && ui.view?.status === 'open') togglePick();
  });

  document.addEventListener('click', (event) => {
    const b = (event.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.steps) {
      const n = Number(b.dataset.steps);
      if (ui.openSteps.has(n)) ui.openSteps.delete(n);
      else ui.openSteps.add(n);
      render();
      return;
    }

    switch (b.dataset.a) {
      case 'min':
      case 'max':
        ui.open = b.dataset.a === 'max';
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
      default:
        return;
    }
    render();
  });

  // The working request's clock, every second, without drawing everything again.
  setInterval(() => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-clock]')) el.textContent = fmt(Date.now() - Number(el.dataset.clock));
  }, 1000);
}

export function startProto(api: string): void {
  API = api;
  listenToPerson();
  fetch(`${API}/state`)
    .then((res) => (res.ok ? (res.json() as Promise<View>) : null))
    .then((view) => {
      if (view) ui.view = view;
      Object.assign(ui, keptLayout(layoutKey()) ?? {});
      restore();
      render();
      layout();
      listen();
    })
    .catch(() => render());
}
