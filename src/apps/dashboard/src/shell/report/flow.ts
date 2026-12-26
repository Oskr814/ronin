import { client, ok } from '@apps/dashboard/src/api.js';
import type { Browser, ReportPage } from '@domains/report/types.js';
import { revealChat } from '../state/chat.js';
import { changed, S, type Page } from '../state/store.js';
import { copyPage, type PageCopy } from './capture/snapshot.js';
import { firstSentence, newReport, type Report } from './state.js';

// Reporting an error of the dashboard, step by step: the person says what
// happens, the issues like it, the agent completes it, and they send it.
// Each answer comes for the report that asked: one closed meanwhile ignores it.

// The agent has a little less (domains/report/propose.ts); then the person is asked.
export const PROPOSAL_WAIT_MS = 60_000;
const POLL_MS = 1000;

const PAGE: Partial<Record<NonNullable<Page>, ReportPage>> = {
  pedidos: 'requests',
  pedido: 'requests',
  reuniones: 'meetings',
  reunion: 'meetings',
  despliegues: 'deploys',
  metricas: 'metrics',
  exploraciones: 'explorations',
  exploracion: 'explorations',
  ajustes: 'settings',
  proyecto: 'project',
};
const pageNow = (): ReportPage => (S.page ? (PAGE[S.page] ?? 'today') : S.sel ? 'item' : 'today');

export function browserOf(agent: string): Browser {
  if (/Firefox|FxiOS/.test(agent)) return 'Firefox';
  if (/Edg/.test(agent)) return 'Edge';
  if (/Chrome|CriOS/.test(agent)) return 'Chrome';

  return /Safari/.test(agent) ? 'Safari' : 'Otro navegador';
}

// Where it was asked from, for each report.
const places = new WeakMap<Report, { page: ReportPage; browser: Browser }>();

const going = (r: Report) => S.report === r;
function set(r: Report, patch: Partial<Report>): void {
  Object.assign(r, patch);
  if (going(r)) changed();
}

const focusBox = () => window.setTimeout(() => document.getElementById('report-text')?.focus(), 0);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function openReport(): void {
  // Before anything on the page changes.
  const copy = copyPage();
  const r = newReport();
  const place = { page: pageNow(), browser: browserOf(navigator.userAgent) };
  places.set(r, place);
  closeReport();
  S.report = r;
  revealChat();
  changed();
  focusBox();

  if (copy) void draw(r, copy);
  void ok(client.api.report.place.$post({ json: place })).then(
    (read) => set(r, { place: read }),
    () => {},
  );
}

// Without an image (a browser that can't draw it) the report goes on without that step.
async function draw(r: Report, copy: PageCopy): Promise<void> {
  try {
    const { asDataUrl, drawPage } = await import('./capture/capture.js');
    const blob = await drawPage(copy);
    const data = await asDataUrl(blob);
    if (going(r)) set(r, { shot: { blob, data, url: URL.createObjectURL(blob) } });
  } catch (error) {
    console.error('No se pudo dibujar la captura', error);
  }
}

export function closeReport(): void {
  if (S.report?.shot) URL.revokeObjectURL(S.report.shot.url);
  S.report = null;
  changed();
}

export const writeText = (r: Report, text: string) => set(r, { text });
export const editDraft = (r: Report, patch: Partial<Report['draft']>) => set(r, { draft: { ...r.draft, ...patch } });

// What's in the box: what happens, the steps, or a change to the card.
export async function send(r: Report): Promise<void> {
  const text = r.text.trim();
  if (!text) return;
  if (r.step === 'review') return change(r, text);
  if (r.step === 'steps') return set(r, { step: 'review', text: '', said: { ...r.said, steps: text }, draft: { ...r.draft, steps: text } });
  if (r.step !== 'write') return;

  set(r, {
    step: 'searching',
    text: '',
    since: new Date().toISOString(),
    said: { ...r.said, what: text },
    draft: { ...r.draft, title: firstSentence(text), what: text },
  });
  const similar = await ok(client.api.report.similar.$post({ json: { text } })).then(
    ({ issues }) => issues,
    () => null,
  );
  if (!going(r)) return;
  if (similar?.length) return set(r, { similar, step: 'similar' });

  set(r, { similar });
  await complete(r);
}

export async function isNone(r: Report): Promise<void> {
  set(r, { none: true });
  await complete(r);
}

type Asked = Parameters<typeof client.api.report.proposal.$post>[0]['json'];

// The agent's answer, or null: there's none, it has no quota, it failed or took too long.
async function ask(r: Report, json: Asked) {
  const until = Date.now() + PROPOSAL_WAIT_MS;
  const { id } = await ok(client.api.report.proposal.$post({ json }));
  while (id && going(r) && Date.now() < until) {
    await wait(POLL_MS);
    const read = await ok(client.api.report.proposal[':id'].$get({ param: { id } }));
    if (read.state === 'done') return read.proposal;
    if (read.state === 'none') return null;
  }

  return null;
}

async function complete(r: Report): Promise<void> {
  set(r, { step: 'reading', since: new Date().toISOString() });
  const proposal = await ask(r, { text: r.said.what, page: places.get(r)!.page }).catch(() => null);
  if (!going(r)) return;
  if (proposal) return set(r, { step: 'review', byAgent: true, draft: { ...r.draft, ...proposal } });

  set(r, { step: 'steps' });
  focusBox();
}

async function change(r: Report, text: string): Promise<void> {
  const last = { ask: text, state: 'working' as const };
  set(r, { text: '', error: null, since: new Date().toISOString(), changes: [...r.changes, last] });
  const proposal = await ask(r, { text: r.said.what, page: places.get(r)!.page, change: { draft: r.draft, ask: text } }).catch(() => null);
  set(r, {
    ...(proposal ? { draft: { ...r.draft, ...proposal } } : {}),
    changes: r.changes.map((c) => (c === last ? { ask: text, state: proposal ? 'done' : 'failed' } : c)),
  });
}

export async function sendIssue(r: Report): Promise<void> {
  if (r.busy) return;
  // The tab opens with the click: after the answer, the browser would block it.
  const tab = r.place?.account && !r.refused ? null : window.open('', '_blank');
  if (tab) tab.opener = null;
  set(r, { busy: true, error: null });
  try {
    const sent = await ok(client.api.report.issue.$post({ json: { draft: r.draft, place: places.get(r)! } }));
    if (!sent.created && sent.refused && !r.refused) {
      tab?.close();
      return set(r, { busy: false, refused: true });
    }
    if (sent.created) tab?.close();
    else if (tab) tab.location.href = sent.url;
    set(r, {
      busy: false,
      sent: sent.created ? { number: sent.number, url: sent.url, left: [] } : { number: null, url: sent.url, left: sent.left },
      step: r.shot ? 'shot' : 'done',
    });
  } catch (error) {
    tab?.close();
    set(r, { busy: false, error: (error as Error).message });
  }
}

export const cancelReport = (r: Report) => set(r, { step: 'cancelled' });
export const finish = (r: Report) => set(r, { step: 'done' });

// Only over https or on the machine itself does the browser copy an image.
export const canCopy = (): boolean => typeof ClipboardItem === 'function' && Boolean(navigator.clipboard?.write);

export function download(r: Report): void {
  if (!r.shot) return;
  const link = document.createElement('a');
  link.href = r.shot.url;
  link.download = 'captura-con-datos-inventados.png';
  link.click();
}

// To paste it in GitHub: copied, or downloaded where it can't be; then the issue, once it's created.
export async function takeShot(r: Report): Promise<void> {
  if (!r.shot || !r.sent) return;
  try {
    if (!canCopy()) download(r);
    else await navigator.clipboard.write([new ClipboardItem({ 'image/png': r.shot.blob })]);
  } catch {
    return set(r, { error: 'El navegador no dejó copiar la captura. Se puede descargar.' });
  }
  // The form is already open in its own tab: opened again, it would lose what was written there.
  if (r.sent.number !== null) window.open(r.sent.url, '_blank', 'noopener');
  finish(r);
}
