import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';

// Reading another item or repository from the chat (#959), on a real
// database: the API reads it with what who wrote the message sees in ronin,
// never more, and nothing writes. Invented repositories and items.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';
const HIDDEN = 'contoso/payroll';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
// ronin serves three repositories; the person sees two of them.
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }, { productRepo: 'contoso/contoso' }, { productRepo: 'contoso/payroll' }],
}));
const reader = (repo: string): Access['repos'][number] => ({
  repo,
  role: 'lectura',
  perms: { notas: false, aprobar: false, acciones: false, desplegar: false },
});
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async (): Promise<Access> => ({ admin: false, repos: [reader('northwind/shoppingcart'), reader('contoso/contoso')] }),
}));

// The page's reads, as the item's page has them: only of a repository the access sees.
const seen = vi.hoisted(() => ({ access: [] as Access[] }));
vi.mock('@apps/api/dashboard/items/service.js', () => {
  const sees = (access: Access, id: string) => access.repos.some((r) => id.startsWith(`${r.repo}#`));
  const pr = {
    number: 27,
    title: 'Suma el envío',
    state: 'OPEN',
    url: 'https://example.test/pr/27',
    author: 'ana-dev',
    body: 'Cierra #12.',
    comments: [{ author: 'luis-qa', body: 'Falta el test.', createdAt: '2026-12-01T00:00:00Z', url: 'https://example.test/pr/27#c1' }],
    baseRefName: 'main',
    headRefName: 'envio',
    files: ['src/cart.ts'],
    changedFiles: 1,
  };
  const files = [
    { path: 'src/cart.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n a\n+envio' },
    { path: 'logo.png', status: 'added', additions: 0, deletions: 0 },
  ];

  return {
    itemContext: async (access: Access, id: string) => {
      seen.access.push(access);

      return sees(access, id) && id.endsWith('#27') ? { entry: { productRepo: id.split('#')[0] }, ref: { kind: 'pr', number: 27 }, detail: { pr } } : null;
    },
    filesContext: async (access: Access, id: string) => {
      seen.access.push(access);

      return sees(access, id) && id.endsWith('#27')
        ? { entry: { productRepo: id.split('#')[0] }, prNumber: 27, files: { headSha: 'a'.repeat(40), files } }
        : null;
    },
  };
});
const code = vi.hoisted(() => ({
  fileAt: vi.fn(async (_project: unknown, ref: string, path: string) => {
    if (path !== 'README.md') throw new IntegrationError('not_found', `${path} no está`);

    return `# Contoso (${ref})`;
  }),
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => ({ project: { repo }, code }) }));

const { takeChatAction } = await import('../actions/take.js');

describe.skipIf(!TEST_DATABASE_URL)('reading another item or repository from the chat (#959)', () => {
  let drop: () => Promise<void>;
  let n = 0;
  let conversation = '';
  let message = 0;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    seen.access = [];
    n++;
    const opened = await openConversation(db!, REPO, { item: `${REPO}#${4000 + n}`, kind: 'change', related: [] });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Lee eso', status: 'taken' })).n;
  });

  async function asked(name: string, input: Record<string, unknown>): Promise<ChatAction> {
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: REPO,
      item: `${REPO}#${4000 + n}`,
      name,
      action: name,
      input,
      askedBy: 'persona',
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  it('reads a PR of this repository by its number, with the access of who asked, without a card', async () => {
    // Act
    const row = await asked('read.item', { item: '#27' });

    // Assert
    expect(row).toMatchObject({ status: 'done', card: null });
    expect(row.result).toMatchObject({
      item: `${REPO}#27`,
      pr: {
        number: 27,
        title: 'Suma el envío',
        base: 'main',
        head: 'envio',
        files: ['src/cart.ts'],
        comments: [{ author: 'luis-qa', body: 'Falta el test.' }],
      },
    });
    expect(seen.access.map((a) => a.repos.map((r) => r.repo))).toEqual([[REPO, OTHER]]);
  });

  it("reads another repository's PR and its diff, one file or all", async () => {
    // Act
    const item = await asked('read.item', { item: `${OTHER}#27` });
    const diff = await asked('read.diff', { item: `${OTHER}#27` });
    const one = await asked('read.diff', { item: `${OTHER}#27`, path: 'src/cart.ts' });
    const none = await asked('read.diff', { item: `${OTHER}#27`, path: 'src/otro.ts' });

    // Assert
    expect(item.status).toBe('done');
    expect(diff.result).toMatchObject({ pr: 27, files: [{ path: 'src/cart.ts' }, { path: 'logo.png' }] });
    expect(diff.result?.diff).toContain('diff --git a/logo.png b/logo.png\n(sin diff');
    expect(one.result).toMatchObject({ files: [{ path: 'src/cart.ts' }], diff: 'diff --git a/src/cart.ts b/src/cart.ts\n@@ -1 +1,2 @@\n a\n+envio' });
    expect(none).toMatchObject({ status: 'refused', error: 'El pull request #27 no cambia src/otro.ts.' });
  });

  it("refuses an item of a repository the person doesn't see, as one that isn't there", async () => {
    // Act
    const item = await asked('read.item', { item: `${HIDDEN}#27` });
    const diff = await asked('read.diff', { item: `${HIDDEN}#27` });

    // Assert
    expect(item).toMatchObject({ status: 'refused', error: 'Ese issue o pull request no existe, o quien te escribió no lo ve en ronin.' });
    expect(diff.status).toBe('refused');
    expect(item.result).toBeNull();
  });

  it('reads a file of another repository the person sees, on its base or a ref', async () => {
    // Act
    const base = await asked('read.file', { repo: OTHER, path: 'README.md' });
    const tagged = await asked('read.file', { repo: 'Contoso/Contoso', path: 'README.md', ref: 'v2' });
    const missing = await asked('read.file', { repo: OTHER, path: 'docs/no.md' });

    // Assert
    expect(base).toMatchObject({ status: 'done', result: { repo: OTHER, ref: 'main', path: 'README.md', text: '# Contoso (main)' } });
    expect(tagged.result).toMatchObject({ ref: 'v2', text: '# Contoso (v2)' });
    expect(missing).toMatchObject({ status: 'refused', error: 'docs/no.md no está en contoso/contoso (main).' });
  });

  it("refuses a file of a repository ronin serves but the person doesn't see, without reading it", async () => {
    // Act
    const hidden = await asked('read.file', { repo: HIDDEN, path: 'README.md' });
    const outside = await asked('read.file', { repo: 'octo/elsewhere', path: 'README.md' });

    // Assert
    expect(hidden).toMatchObject({ status: 'refused', error: 'Ese repositorio no está en ronin, o quien te escribió no lo ve.' });
    expect(outside.status).toBe('refused');
    expect(code.fileAt).not.toHaveBeenCalled();
  });
});
