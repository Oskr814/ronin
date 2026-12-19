import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { addMessage as addChatMessage, openConversation } from '@domains/chat/store.js';
import { createPrototype, savePrototypeVersion } from '@domains/spec/prototypes.js';
import { getSession } from '@domains/spec/store.js';

const REPO = 'northwind/shoppingcart';
let db: Db | null = null;
const launched: Array<{ name: string; request: unknown }> = [];

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/workers/worker-launch.js', () => ({
  launchWorker: (name: string, request: unknown) => {
    launched.push({ name, request });
    return 1;
  },
}));
vi.mock('@domains/model/tracker-work.js', () => ({ adoptRepoIssue: async () => false }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  issueOfItem: async (_access: Access, id: string) => {
    const match = /^northwind\/shoppingcart#(\d+)$/.exec(id);
    if (!match) return null;
    return { entry: { productRepo: REPO }, ref: { kind: 'issue', number: Number(match[1]) }, title: 'Descuentos por volumen', workId: null };
  },
}));

const { specRoutes } = await import('./spec.js');
const { specLiveRoutes } = await import('./spec-live.js');

const member = (acciones: boolean): Access => ({
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } }],
});
const env = (login: string, access: Access) => ({ session: { login, token: 't' }, access });

function call(path: string, init: RequestInit, login = 'ana-dev', access = member(true)) {
  return specRoutes().request(path, init, env(login, access) as never);
}

function live(path: string, init: RequestInit, login = 'ana-dev', access = member(true)) {
  return specLiveRoutes(() => null).request(path, init, env(login, access) as never);
}

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe.skipIf(!TEST_DATABASE_URL)("a spec's routes", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });

  afterAll(async () => {
    await drop();
  });

  it("start a spec with its first message, in the issue's folder and branch, and start its process", async () => {
    // Arrange
    launched.length = 0;

    // Act
    const res = await call('/', json({ item: `${REPO}#41`, app: 'webapp', text: 'Empieza por el carrito' }));

    // Assert
    expect(res.status).toBe(200);
    const body = (await res.json()) as { session: Record<string, unknown>; messages: Array<Record<string, unknown>> };
    expect(body.session).toMatchObject({ issue: '41', branch: 'ronin/41/spec', appName: 'webapp', requestedBy: 'ana-dev', status: 'starting' });
    expect(String(body.session.specDir)).toMatch(/^docs\/ronin\/specs\/\d{4}-\d{2}-\d{2}-descuentos-por-volumen$/);
    expect(body.session).not.toHaveProperty('checkout');
    expect(body.messages).toEqual([expect.objectContaining({ author: 'ana-dev', text: 'Empieza por el carrito', status: 'queued' })]);
    expect(launched).toEqual([{ name: 'domains/spec/worker', request: { repo: REPO, session: body.session.id } }]);
  });

  it('refuse a second spec on the same issue while one is open', async () => {
    // Arrange
    await call('/', json({ item: `${REPO}#42` }));

    // Act
    const res = await call('/', json({ item: `${REPO}#42` }), 'luis-qa');

    // Assert
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'este issue ya tiene un spec en curso, que pidió ana-dev' });
  });

  it("let anyone with the repo's actions talk, and the rest only read", async () => {
    // Arrange
    const started = (await (await call('/', json({ item: `${REPO}#43` }))).json()) as { session: { id: string } };
    const id = started.session.id;

    // Act
    const other = await call(`/${id}/messages`, json({ text: 'Yo también opino' }), 'luis-qa');
    const reader = await call(`/${id}/messages`, json({ text: 'Hola' }), 'eva-lectura', member(false));
    const read = await call(`/${id}`, { method: 'GET' }, 'eva-lectura', member(false));
    const stranger = await call(`/${id}`, { method: 'GET' }, 'zoe', { admin: false, repos: [] });

    // Assert
    expect(other.status).toBe(200);
    expect(reader.status).toBe(403);
    expect(read.status).toBe(200);
    expect(((await read.json()) as { messages: unknown[] }).messages).toHaveLength(2);
    expect(stranger.status).toBe(404);
  });

  it("give the issue's page the last messages and how many came before, and all of them when asked", async () => {
    // Arrange
    const started = (await (await call('/', json({ item: `${REPO}#49`, text: 'Mensaje 1' }))).json()) as { session: { id: string } };
    for (let i = 2; i <= 8; i++) await call(`/${started.session.id}/messages`, json({ text: `Mensaje ${i}` }));

    // Act
    const last = (await (await call(`/?item=${encodeURIComponent(`${REPO}#49`)}`, { method: 'GET' })).json()) as {
      messages: Array<{ text: string }>;
      earlier: number;
    };
    const all = (await (await call(`/?item=${encodeURIComponent(`${REPO}#49`)}&all=1`, { method: 'GET' })).json()) as {
      messages: unknown[];
      earlier: number;
    };

    // Assert
    expect(last.earlier).toBe(2);
    expect(last.messages.map((m) => m.text)).toEqual(['Mensaje 3', 'Mensaje 4', 'Mensaje 5', 'Mensaje 6', 'Mensaje 7', 'Mensaje 8']);
    expect(all).toMatchObject({ earlier: 0 });
    expect(all.messages).toHaveLength(8);
  });

  it('take files as multipart, refuse a type it does not read, and never show where they are kept', async () => {
    // Arrange
    const started = (await (await call('/', json({ item: `${REPO}#44` }))).json()) as { session: { id: string } };
    const id = started.session.id;
    const form = new FormData();
    form.append('text', 'Así se ve hoy');
    form.append('files', new File(['png'], 'carrito.png', { type: 'image/png' }));
    const bad = new FormData();
    bad.append('files', new File(['x'], 'app.exe'));

    // Act
    const ok = await call(`/${id}/messages`, { method: 'POST', body: form });
    const refused = await call(`/${id}/messages`, { method: 'POST', body: bad });
    const read = (await (await call(`/${id}`, { method: 'GET' })).json()) as { messages: Array<{ attachments: Array<Record<string, unknown>> }> };
    const file = await call(`/${id}/attachments/2/0`, { method: 'GET' });

    // Assert
    expect(ok.status).toBe(200);
    expect(refused.status).toBe(400);
    expect(read.messages[1]!.attachments).toEqual([{ name: 'carrito.png', type: 'image/png', size: 3 }]);
    expect(file.headers.get('content-type')).toBe('image/png');
    expect(await file.text()).toBe('png');
  });

  it('adjust a prototype live: its page with the chat, what the chat shows, and a change for the spec process (#931)', async () => {
    // Arrange
    const started = (await (await call('/', json({ item: `${REPO}#48` }))).json()) as { session: { id: string } };
    const session = (await getSession(db!, started.session.id))!;
    const made = await createPrototype(db!, session, { instruction: 'La lista', requestedBy: 'ana-dev' });
    await savePrototypeVersion(db!, session, made.n, { html: '<html><body><main>La lista</main></body></html>', message: null });
    const base = `/${session.id}/prototypes/${made.n}/live`;
    const conversation = await openConversation(db!, REPO, { item: session.item, kind: 'issue', related: [] });
    await addChatMessage(db!, conversation, { kind: 'person', author: 'luis-qa', text: '¿Y en el celular?', status: 'done' });

    // Act
    const page = await live(base, { method: 'GET' });
    const refused = await live(`${base}/ask`, json({ text: 'En azul' }), 'luis-qa', member(false));
    const asked = await live(`${base}/ask`, json({ text: 'El total en azul', pick: { label: '<b> «Total»', selector: 'main > b' } }));
    const seen = (await (await live(`${base}/state`, { method: 'GET' }, 'luis-qa', member(false))).json()) as Record<string, unknown>;
    const dashboard = (await (await call(`/?item=${encodeURIComponent(session.item)}`, { method: 'GET' })).json()) as { asks: unknown };

    // Assert
    const html = await page.text();
    const nonce = /script-src 'nonce-([^']+)'/.exec(page.headers.get('content-security-policy') ?? '')?.[1];
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).toBe(
      `<html><body><main>La lista</main><script nonce="${nonce}" src="/__ronin/loader.js" data-api="/api/spec${base}" data-version="1" defer></script></body></html>`,
    );
    expect(refused.status).toBe(403);
    expect(asked.status).toBe(200);
    // The issue's conversation, with what was asked here in it: the same in the dashboard.
    const ask = { text: 'El total en azul', status: 'queued', refs: [{ kind: 'prototype', n: made.n, element: { label: '<b> «Total»' } }] };
    expect(seen).toMatchObject({
      me: 'luis-qa',
      edits: false,
      closed: false,
      working: false,
      proto: { n: made.n, issue: session.issueKey, version: 1 },
      messages: [{ login: 'luis-qa', text: '¿Y en el celular?' }, ask],
    });
    expect(dashboard.asks).toEqual([expect.objectContaining(ask)]);
  });

  it('serve a prototype in HTML isolated, its last version, and nothing for one without a page (#931)', async () => {
    // Arrange
    const started = (await (await call('/', json({ item: `${REPO}#47` }))).json()) as { session: { id: string } };
    const session = (await getSession(db!, started.session.id))!;
    const made = await createPrototype(db!, session, { instruction: 'La lista', requestedBy: 'ana-dev' });
    const empty = await call(`/${session.id}/prototypes/${made.n}/html`, { method: 'GET' });
    await savePrototypeVersion(db!, session, made.n, { html: '<main>La lista</main>', message: null });

    // Act
    const page = await call(`/${session.id}/prototypes/${made.n}/html`, { method: 'GET' });

    // Assert
    expect(empty.status).toBe(404);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toMatch(/^sandbox; default-src 'none'; style-src 'unsafe-inline'/);
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(await page.text()).toBe('<main>La lista</main>');
  });

  it('ask for the pull request once there is a draft, and only once', async () => {
    // Arrange
    const started = (await (await call('/', json({ item: `${REPO}#46` }))).json()) as { session: { id: string } };
    const id = started.session.id;
    const { updateSession } = await import('@domains/spec/store.js');

    // Act
    const early = await call(`/${id}/pr`, { method: 'POST' });
    await updateSession(db!, id, {
      status: 'idle',
      files: [{ path: 'docs/ronin/specs/x/spec.md', status: 'added', additions: 3, deletions: 0, patch: '', changedIn: 2 }],
    });
    const asked = await call(`/${id}/pr`, { method: 'POST' }, 'luis-qa');
    const again = await call(`/${id}/pr`, { method: 'POST' });

    // Assert
    expect(early.status).toBe(409);
    expect(asked.status).toBe(200);
    expect(again.status).toBe(409);
    const read = (await (await call(`/${id}`, { method: 'GET' })).json()) as { session: Record<string, unknown> };
    expect(read.session).toMatchObject({ prState: 'requested', prRequestedBy: 'luis-qa', status: 'starting' });
  });

  it('stop a spec: closed, and a worker takes its things down', async () => {
    // Arrange
    const started = (await (await call('/', json({ item: `${REPO}#45` }))).json()) as { session: { id: string } };
    const id = started.session.id;
    launched.length = 0;

    // Act
    const res = await call(`/${id}/stop`, { method: 'POST' }, 'luis-qa');
    const after = await call(`/${id}/messages`, json({ text: 'Hola' }));

    // Assert
    expect(res.status).toBe(200);
    const read = (await (await call(`/${id}`, { method: 'GET' })).json()) as { session: Record<string, unknown> };
    expect(read.session).toMatchObject({ status: 'closed', outcome: 'stopped', stoppedBy: 'luis-qa' });
    expect(launched).toEqual([{ name: 'domains/spec/worker', request: { repo: REPO, session: id } }]);
    expect(after.status).toBe(409);
  });
});
