import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access, WorkspaceScope } from '@domains/access/types.js';
import type { ChatView } from '../types.js';

// What the dashboard writes to the chat, on a real database and real files:
// a message, its attachments, and stopping the answer.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';
const launched: Array<{ conversation: string; login: string; branch: string | null; repo: string }> = [];
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO }, { productRepo: OTHER }],
}));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: never) => launched.push(request) }));
// Issue 12 has the open PR 51; PR 52 comes from a fork.
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (access: Access, id: string) => {
    const match = /^northwind\/shoppingcart#(\d+)$/.exec(id);
    if (!match || !access.repos.some((r) => r.repo === REPO)) return null;
    const number = Number(match[1]);
    const prs = [
      { number: 51, headRefName: 'arregla-el-carrito' },
      { number: 52, headRefName: 'main', fork: true },
    ];
    const ref = number > 50 ? { kind: 'pr', number } : { kind: 'issue', number };

    return { entry: { productRepo: REPO }, ref, gh: { issues: [], prs, prIssue: { 51: 12 } }, changedSince: 0 };
  },
}));

const { chatRoutes } = await import('../routes.js');

const member = (acciones = true, ...repos: string[]): Access => ({
  admin: false,
  repos: (repos.length ? repos : [REPO, OTHER]).map((repo) => ({ repo, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } })),
});
const scope: WorkspaceScope = { current: 'tienda', list: [] };

const call = (path: string, init?: RequestInit, login = 'ana-dev', access = member()) =>
  chatRoutes().request(path, init, { session: { login, token: 't' }, access, scope } as never);

let sent = 0;
// As the page sends it (apps/dashboard/src/lib/chat/api.ts).
const send = (fields: Record<string, string>, files: File[] = [], login?: string, access?: Access) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ clientId: `m${++sent}`, text: 'Hola', mode: 'ask', refs: '[]', pageUrl: '/', ...fields }))
    form.append(key, value);
  for (const f of files) form.append('files', f);

  return call('/messages', { method: 'POST', body: form }, login, access);
};
const item = (n: number) => `${REPO}#${n}`;
const read = async (n: number, login?: string) => (await (await call(`/?item=${encodeURIComponent(item(n))}`, undefined, login)).json()) as ChatView;
const stop = (id: string, login?: string, access?: Access) =>
  call(`/${id}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, login, access);
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];

describe.skipIf(!TEST_DATABASE_URL)('writing to the chat', () => {
  const root = mkdtempSync(join(tmpdir(), 'ronin-chat-files-'));
  const mutable = config as { chatAttachmentsDir: string };
  const before = config.chatAttachmentsDir;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    mutable.chatAttachmentsDir = root;
    const made = await testDb();
    db = made.db;
    drop = made.drop;
    await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: null, code_connection_id: null, issues_scope: '{}', default_agent_connection_id: null })
      .execute();
  });

  afterAll(async () => {
    mutable.chatAttachmentsDir = before;
    rmSync(root, { recursive: true, force: true });
    await drop();
  });

  beforeEach(async () => {
    launched.length = 0;
    await db!.deleteFrom('conversations').execute();
  });

  it("writes in the item's conversation, its PR's too, and starts the person's session on its branch", async () => {
    // Act
    const first = await send({ item: item(12), text: ' ¿Por qué falla? ', pageUrl: '/northwind/shoppingcart/issues/12?tab=files' });
    const second = await send({ item: item(51) }, [], 'luis-qa');

    // Assert
    const a = (await first.json()) as { conversation: string; n: number };
    const b = (await second.json()) as { conversation: string; n: number };
    expect([first.status, second.status, a.n, b.n]).toEqual([201, 201, 1, 2]);
    expect(b.conversation).toBe(a.conversation);
    expect((await read(12)).messages[0]).toMatchObject({ login: 'ana-dev', text: '¿Por qué falla?', status: 'queued', mode: 'ask' });
    expect(launched).toEqual([
      { repo: REPO, conversation: a.conversation, login: 'ana-dev', branch: 'arregla-el-carrito' },
      { repo: REPO, conversation: a.conversation, login: 'luis-qa', branch: 'arregla-el-carrito' },
    ]);
  });

  it('takes a message sent again only once, with its files, in an item or in a new conversation', async () => {
    // Arrange
    const file = () => new File(['hola'], 'notas.md');
    const again = async (fields: Record<string, string>) => {
      const answers = [await send(fields, [file()]), await send(fields, [file()])];
      return Promise.all(answers.map((r) => r.json() as Promise<{ conversation: string; n: number }>));
    };

    // Act
    const [first, second] = await again({ clientId: 'igual', item: item(12) });
    const [third, fourth] = await again({ clientId: 'igual' });

    // Assert
    expect(second).toEqual(first);
    expect(fourth).toEqual(third);
    expect(third!.conversation).not.toBe(first!.conversation);
    expect([first, third].map((c) => readdirSync(join(root, c!.conversation)).length)).toEqual([1, 1]);
    expect(launched).toHaveLength(2);
  });

  it('starts a conversation of the workspace on the repo of the page, only theirs, and goes on with it', async () => {
    // Act
    const started = (await (await send({ text: 'Ideas para el envío', pageUrl: `/${OTHER}/issues/3` })).json()) as { conversation: string };
    const more = await send({ conversation: started.conversation, text: 'Otra' });
    const theirs = await send({ conversation: started.conversation }, [], 'luis-qa');

    // Assert
    expect(launched[0]).toMatchObject({ repo: OTHER, branch: null });
    expect(await more.json()).toEqual({ conversation: started.conversation, n: 2 });
    expect(await errorOf(theirs)).toEqual([404, 'no existe esa conversación']);
  });

  it('refuses what can not go, and leaves nothing written', async () => {
    // Arrange
    const text = (name: string, size = 1) => new File([new Uint8Array(size)], name);

    // Act
    const answers = [
      await send({ item: item(12) }, [], 'eva', member(false, REPO)),
      await send({ item: item(12) }, [], 'zoe', member(true, OTHER)),
      await send({ item: item(12), text: '  ' }),
      await send({ item: item(12), clientId: ' ' }),
      await send({ item: item(13), mode: 'change' }),
      await send({ item: item(12), refs: '[{"kind":"code"}]' }),
      await send({ item: item(12), refs: '[{"kind":"comment","source":"comment","id":"31","author":"luis-qa","said":[]}]' }),
      await send({ item: item(12) }, [text('virus.exe')]),
      await send({ item: item(12) }, [text('grande.pdf', 10 * 1024 * 1024 + 1)]),
      await send(
        {},
        [1, 2, 3, 4, 5, 6].map((n) => text(`${n}.txt`)),
      ),
    ];

    // Assert
    expect(answers.map((r) => r.status)).toEqual([403, 404, 400, 400, 409, 400, 400, 415, 413, 413]);
    expect(await errorOf(answers[2]!)).toEqual([400, 'Falta el mensaje.']);
    expect(await errorOf(answers[4]!)).toEqual([409, 'Este issue todavía no tiene rama.']);
    expect(await db!.selectFrom('conversations').select('id').execute()).toEqual([]);
    expect(launched).toEqual([]);
  });

  it('writes a message in Cambiar on an open branch, and a skill that changes it only in Cambiar', async () => {
    // Act
    const change = await send({ item: item(12), mode: 'change', text: 'Que el botón diga «Pagar»' });
    const fixAsking = await send({ item: item(12), skill: 'fix-ci', text: '' });
    const fixChanging = await send({ item: item(12), mode: 'change', skill: 'fix-ci', text: '' });
    const fork = await send({ item: item(52), mode: 'change' });

    // Assert
    expect([change.status, fixChanging.status]).toEqual([201, 201]);
    expect(await errorOf(fixAsking)).toEqual([409, '/fix-ci cambia la rama: elige Cambiar para usarla.']);
    expect(await errorOf(fork)).toEqual([409, 'Su rama es de un fork.']);
    const rows = await db!.selectFrom('conversation_messages').select(['mode', 'skill']).orderBy('n').execute();
    expect(rows).toEqual([
      { mode: 'change', skill: null },
      { mode: 'change', skill: 'fix-ci' },
    ]);
  });

  it('keeps the lines and comments a message refers to and the page it came from, never a host', async () => {
    // Arrange
    const ref = { kind: 'code', path: 'src/cart.ts', from: 10, to: 12, sha: 'abc1234' };
    const comment = {
      kind: 'comment',
      source: 'thread',
      id: 'review-comment:7',
      thread: 'thread:T1',
      author: 'luis-qa',
      path: 'src/cart.ts',
      line: 12,
      said: [{ author: 'luis-qa', body: 'Falta el test.' }],
    };

    // Act
    await send({ item: item(12), refs: JSON.stringify([ref, comment]), pageUrl: '/northwind/shoppingcart/pull/51' });
    await send({ item: item(12), pageUrl: 'https://pedidos.example.com/x' });
    await send({ item: item(12), pageUrl: '//pedidos.example.com/x' });

    // Assert
    expect((await read(12)).messages[0]!.refs).toEqual([ref, comment]);
    const rows = await db!.selectFrom('conversation_messages').select('page_url').orderBy('n').execute();
    expect(rows.map((r) => r.page_url)).toEqual(['/northwind/shoppingcart/pull/51', null, null]);
  });

  it("keeps where in the preview it was written (#1084), one page at most and never another site's", async () => {
    // Arrange
    const preview = {
      kind: 'preview',
      page: '/pedidos?estado=abierto',
      element: { label: '<button> «Guardar»', selector: 'form > button', file: 'src/Form.tsx:12' },
    };

    // Act
    const kept = await send({ item: item(12), refs: JSON.stringify([preview]) });
    const two = await send({ item: item(12), refs: JSON.stringify([preview, { kind: 'preview', page: '/' }]) });
    const host = await send({ item: item(12), refs: JSON.stringify([{ kind: 'preview', page: '//pedidos.example.com/x' }]) });
    const extra = await send({ item: item(12), refs: JSON.stringify([{ ...preview, element: { ...preview.element, html: '<b>' } }]) });

    // Assert
    expect([kept.status, two.status, host.status, extra.status]).toEqual([201, 400, 400, 400]);
    expect((await read(12)).messages[0]!.refs).toEqual([preview]);
  });

  it('keeps a finding of the PR as ronin found it, with the diff the page showed, and refuses one that is not there (#1149)', async () => {
    // Arrange
    const [found] = await db!
      .insertInto('pr_findings')
      .values({
        repo: REPO,
        pr: 51,
        path: 'src/cart/coupon.ts',
        side: 'new',
        line_from: 3,
        line_to: 3,
        snippet: 'total - discount',
        line_text: '  return total - discount;',
        kind: 'bug',
        title: 'Puede quedar negativo',
        text: 'Un cupón mayor que el total deja el pedido en negativo.',
        origin: 'reading',
        found_sha: 'abc1234',
        seen_sha: 'abc1234',
      })
      .returning('id')
      .execute();
    const id = found!.id;
    // What the page sends: what it showed of it, which the API reads again.
    const sentRef = { kind: 'finding', id, pr: 51, path: 'src/otro.ts', finding: 'shortcut', title: 'Otro', around: '+  return total - discount;' };

    // Act
    const kept = await send({ item: item(51), refs: JSON.stringify([sentRef]) });
    const gone = await send({ item: item(51), refs: JSON.stringify([{ ...sentRef, id: '0b7c1f9e-2d4a-4c1e-9f3a-5e6d7c8b9a01' }]) });

    // Assert
    expect([kept.status, gone.status]).toEqual([201, 409]);
    expect((await read(51)).messages.at(-1)!.refs).toEqual([
      {
        kind: 'finding',
        id,
        pr: 51,
        path: 'src/cart/coupon.ts',
        side: 'new',
        from: 3,
        to: 3,
        finding: 'bug',
        title: 'Puede quedar negativo',
        text: 'Un cupón mayor que el total deja el pedido en negativo.',
        snippet: 'total - discount',
        sha: 'abc1234',
        around: '+  return total - discount;',
      },
    ]);
  });

  it('opens an attachment for who sees the conversation, until it is deleted', async () => {
    // Arrange
    const { conversation } = (await (await send({ item: item(12), text: '' }, [new File(['hola'], 'notas.md')])).json()) as { conversation: string };
    const { href, ...file } = (await read(12)).messages[0]!.files![0]!;
    const path = href!.replace('/api/chat', '');

    // Act
    const opened = await call(path, undefined, 'luis-qa');
    const stranger = await call(path, undefined, 'zoe', member(true, OTHER));
    const missing = [await call(path.replace(/0$/, '7')), await call(path.replace(/1\/0$/, '9/0'))];
    rmSync(join(root, conversation), { recursive: true });
    const gone = await call(path);

    // Assert
    expect(file).toEqual({ name: 'notas.md', size: 4 });
    expect([opened.status, await opened.text()]).toEqual([200, 'hola']);
    expect(opened.headers.get('Content-Type')).toBe('text/markdown');
    expect(opened.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(stranger.status).toBe(404);
    expect(missing.map((r) => r.status)).toEqual([404, 404]);
    expect(await errorOf(gone)).toEqual([404, 'ese archivo ya no está']);
    expect(existsSync(join(root, conversation))).toBe(false);
  });

  it('stops what waits for the person, and only theirs', async () => {
    // Arrange
    const { conversation } = (await (await send({ item: item(12) })).json()) as { conversation: string };
    await send({ item: item(12) }, [], 'luis-qa');

    // Act
    const stopped = await stop(conversation);
    const stranger = await stop(conversation, 'zoe', member(true, OTHER));

    // Assert
    expect([stopped.status, await stopped.json(), stranger.status]).toEqual([200, { ok: true }, 404]);
    expect((await read(12)).messages.map((m) => [m.status, m.login])).toEqual([
      ['done', 'ana-dev'],
      ['queued', 'luis-qa'],
      ['notice', null],
    ]);
  });

  it("reads the base for a fork's PR, whose branch is not in the repo", async () => {
    // Act
    await send({ item: item(52) });
    const view = await read(52);

    // Assert
    expect(launched[0]!.branch).toBeNull();
    expect(view.branch).toBeNull();
    expect(view.options.change).toEqual({ allowed: false, reason: 'Su rama es de un fork.' });
  });

  it('takes back the message of the box to edit it, with its files; not one ronin already reads', async () => {
    // Arrange
    const withdraw = (id: string, n: number) =>
      call(`/${id}/messages/${n}/withdraw`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const sent = (await (await send({ item: item(12), hold: '1' }, [new File(['x'], 'nota.md', { type: 'text/markdown' })])).json()) as {
      conversation: string;
      n: number;
      editMs?: number;
    };
    const unheld = (await (await send({ item: item(12), text: 'Analizar este pull request' })).json()) as { n: number; editMs?: number };
    const kept = existsSync(join(root, sent.conversation)) ? readdirSync(join(root, sent.conversation), { recursive: true }) : [];

    // Act
    const taken = await withdraw(sent.conversation, sent.n);
    const refused = await withdraw(sent.conversation, unheld.n);

    // Assert
    expect([sent.editMs, unheld.editMs]).toEqual([3000, undefined]);
    expect(taken.status).toBe(200);
    expect(await errorOf(refused)).toEqual([409, 'El mensaje ya se está leyendo: no se puede editar.']);
    expect((await read(12)).messages.map((m) => m.text)).toEqual(['Analizar este pull request']);
    expect(readdirSync(join(root, sent.conversation), { recursive: true }).length).toBe(kept.length - 1);
  });
});
