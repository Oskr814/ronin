import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { resolveFinding, saveFindings } from '@domains/review/findings/store.js';

// Reading another item or repository from the chat (#959), on a real
// database: the API reads it with what who wrote the message sees in ronin,
// never more, and nothing writes. Invented repositories and items.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';
const HIDDEN = 'contoso/payroll';
let db: Db | null = null;
// The other repository's clone, as ronin keeps it: made in beforeAll.
const clone = vi.hoisted(() => ({ path: '/no-existe' }));

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
// ronin serves three repositories; the person sees two of them.
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [
    { productRepo: 'northwind/shoppingcart' },
    { productRepo: 'contoso/contoso', productRepoPath: clone.path },
    { productRepo: 'contoso/payroll', productRepoPath: clone.path },
  ],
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
// The workspaces' trackers (#1124): this repository's in Linear, the other's
// in GitHub, and the hidden one's in Jira, with an issue that's only there.
const trackers = vi.hoisted(() => {
  const work = (key: string, title: string, assignee: string | null) => ({
    ref: { connectionId: 'conn-linear', kind: 'work', id: `id-${key}` },
    key,
    title,
    body: `Lo que pide ${key}.`,
    status: 'open',
    stateName: 'En curso',
    closedReason: null,
    assignee: assignee ? { id: `u-${assignee}`, login: assignee } : null,
    author: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    url: `https://example.test/${key}`,
    updatedAt: new Date('2026-12-02T00:00:00Z'),
  });
  const linear = {
    search: vi.fn(async (key: string) => (key.toUpperCase() === 'SAN-39' ? [work('SAN-39', 'Checkout en un paso', 'Ana')] : [])),
    comments: vi.fn(async () => [{ ref: { id: 'c1' }, author: 'Luis', body: 'Falta el diseño.', createdAt: new Date('2026-12-03T00:00:00Z') }]),
    children: vi.fn(async () => [work('SAN-40', 'Guardar la dirección', null)]),
  };
  const jira = { search: vi.fn(async () => [work('PAY-1', 'Nómina', null)]), comments: vi.fn(async () => []) };
  const github = { search: vi.fn(async () => []) };
  const of: Record<string, unknown> = {
    'northwind/shoppingcart': { connectionId: 'conn-linear', integration: 'linear', issues: linear },
    'contoso/contoso': { connectionId: 'conn-github', integration: 'github', issues: github },
    'contoso/payroll': { connectionId: 'conn-jira', integration: 'jira', issues: jira },
  };

  return { linear, jira, github, of };
});
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async (repo: string) => trackers.of[repo] }));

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

  it("reads an issue of the workspace's tracker by its key, with its assignee and its children (#1124)", async () => {
    // Act
    const row = await asked('read.item', { item: 'san-39' });

    // Assert
    expect(row).toMatchObject({ status: 'done', card: null });
    expect(row.result).toEqual({
      item: 'SAN-39',
      work: {
        tracker: 'linear',
        key: 'SAN-39',
        title: 'Checkout en un paso',
        state: 'En curso',
        assignee: 'Ana',
        url: 'https://example.test/SAN-39',
        body: 'Lo que pide SAN-39.',
        comments: [{ author: 'Luis', at: '2026-12-03T00:00:00.000Z', body: 'Falta el diseño.' }],
        children: [{ key: 'SAN-40', title: 'Guardar la dirección', state: 'En curso', assignee: null, url: 'https://example.test/SAN-40' }],
      },
    });
    expect(trackers.github.search).not.toHaveBeenCalled();
  });

  it("looks for issues in the tracker of the conversation's repository, and not in one the person doesn't see (#1294)", async () => {
    // Act
    const found = await asked('read.issues', { query: 'SAN-39' });
    const hidden = await asked('read.issues', { query: 'nómina', repo: 'contoso/payroll' });

    // Assert
    expect(found.result).toEqual({
      repo: REPO,
      tracker: 'linear',
      issues: [{ issue: 'SAN-39', title: 'Checkout en un paso', state: 'En curso', url: 'https://example.test/SAN-39' }],
    });
    expect(hidden).toMatchObject({ status: 'refused' });
    expect(trackers.jira.search).not.toHaveBeenCalled();
  });

  it("refuses a key that isn't in the trackers the person sees, without reading the hidden one's (#1124)", async () => {
    // Act
    const row = await asked('read.item', { item: 'PAY-1' });

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'Ese issue no está en el tracker de los workspaces que ve quien te escribió.' });
    expect(trackers.linear.search).toHaveBeenCalledWith('PAY-1', { first: 5 });
    expect(trackers.jira.search).not.toHaveBeenCalled();
  });

  it("reads the PR's pending findings, the gravest first, without the resolved ones or what marks the covered code", async () => {
    // Arrange
    const headSha = 'a'.repeat(40);
    const finding = (kind: 'bug' | 'decision' | 'covered', title: string, snippet?: string) => ({
      path: 'src/cart.ts',
      from: 2,
      kind,
      title,
      text: `${title}.`,
      ...(snippet ? { snippet } : {}),
    });
    const saved = await saveFindings(db!, {
      repo: REPO,
      pr: 27,
      headSha,
      origin: 'reading',
      findings: [
        finding('decision', 'Envío fijo'),
        finding('bug', 'El envío se suma dos veces'),
        finding('covered', 'Cubre el total'),
        finding('bug', 'Ya resuelto', 'envio'),
      ],
      lineText: () => 'envio',
    });
    await resolveFinding(db!, { repo: REPO, pr: 27, id: saved.ids[3]!, by: 'persona' });

    // Act
    const row = await asked('read.findings', { item: '#27' });
    const hidden = await asked('read.findings', { item: `${HIDDEN}#27` });

    // Assert
    expect(row).toMatchObject({ status: 'done', card: null });
    expect(row.result).toEqual({
      pr: 27,
      head: headSha,
      findings: [
        { id: saved.ids[1], kind: 'bug', path: 'src/cart.ts', from: 2, to: 2, title: 'El envío se suma dos veces', text: 'El envío se suma dos veces.' },
        { id: saved.ids[0], kind: 'decision', path: 'src/cart.ts', from: 2, to: 2, title: 'Envío fijo', text: 'Envío fijo.' },
      ],
      closed: 1,
    });
    expect(hidden).toMatchObject({ status: 'refused', error: 'Ese issue no tiene un pull request, o quien te escribió no lo ve en ronin.' });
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

  describe('which repositories there are, and their files (#1161)', () => {
    let root = '';

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'ronin-reads-'));
      const git = (...args: string[]) => promisify(execFile)('git', ['-C', root, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...args]);
      await git('init', '-q', '-b', 'main');
      await mkdir(join(root, 'src'));
      await writeFile(join(root, 'README.md'), '# Contoso\n');
      await writeFile(join(root, 'src/cupón.ts'), 'const a = 1;\nexport const applyCoupon = a;\n');
      await git('add', '.');
      await git('commit', '-q', '-m', 'inicio');
      await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    });

    beforeEach(() => {
      clone.path = root;
    });

    afterAll(() => rm(root, { recursive: true, force: true }));

    it('says the ones the person sees, and no other', async () => {
      const row = await asked('read.repos', {});

      expect(row).toMatchObject({ status: 'done', card: null });
      expect(row.result).toEqual({
        repos: [
          { repo: REPO, base: 'main', thisConversation: true },
          { repo: OTHER, base: 'main' },
        ],
      });
    });

    it('lists the files of one, or of a folder, and finds a text in them', async () => {
      // Act
      const all = await asked('read.files', { repo: OTHER });
      const folder = await asked('read.files', { repo: OTHER, path: 'src' });
      const text = await asked('read.files', { repo: OTHER, search: 'applycoupon' });
      const flag = await asked('read.files', { repo: OTHER, search: '--open-files-in-pager=id' });

      // Assert
      expect(all.result).toEqual({ repo: OTHER, ref: 'main', total: 2, files: ['README.md', 'src/cupón.ts'] });
      expect(folder.result).toMatchObject({ files: ['src/cupón.ts'] });
      expect(text.result).toMatchObject({ total: 1, matches: [{ path: 'src/cupón.ts', line: 2, text: 'export const applyCoupon = a;' }] });
      expect(flag.result).toMatchObject({ total: 0, matches: [] });
    });

    it("refuses one the person doesn't see, and says when its clone isn't ready", async () => {
      // Act
      const hidden = await asked('read.files', { repo: HIDDEN });
      clone.path = '/no-existe';
      const fresh = await asked('read.files', { repo: OTHER });

      // Assert
      expect(hidden).toMatchObject({ status: 'refused', error: 'Ese repositorio no está en ronin, o quien te escribió no lo ve.' });
      expect(fresh.status).toBe('refused');
      expect(fresh.error).toContain('todavía se está preparando');
    });
  });
});
