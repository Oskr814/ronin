import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { createRequest, getRequest, updateRequest } from '../requests.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// Each read of a request resumes the agent's session that read it before
// (#841), told only what came after. Invented data.
useTestDb(['portal_requests', 'portal_users', 'meetings', 'deploys', 'portal_updates', 'quotas', 'repo_state', 'locks', 'lock_waits', 'runs', 'settings_log']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const base = join(tmpdir(), `ronin-classify-session-${process.pid}`);
const reads: Array<{ conversation: Array<{ text: string }>; resumed?: boolean; session?: { resume: string | null; dir: string } }> = [];
let next = 0;
// What the person does while it reads.
let meanwhile: (() => Promise<unknown>) | null = null;
vi.mock('@platform/agents/agent-task.js', () => ({
  runAgentTask: vi.fn(async (task: Record<string, any>) => {
    reads.push({ conversation: task.conversation, resumed: task.resumed, session: { resume: task.session.resume, dir: task.session.dir } });
    if (meanwhile) {
      await meanwhile();
      throw new Error('cortada');
    }
    await task.session.onSession(`s-${++next}`);
    await writeFile(task.outputPath as string, JSON.stringify({ accion: 'preguntar', mensaje: '¿En qué pantalla?' }));
  }),
}));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'acme/tienda', productRepoPath: '/repo', worktreeBasePath: base }),
  withActiveRepo: (_e: unknown, fn: () => unknown) => fn(),
}));
vi.mock('@platform/agents/repo-agent.js', async () => {
  const { ClaudeAgent } = await import('@platform/integrations/claude/agent.js');
  const account = () => ({ kind: 'claude', account: 'tienda', claudeConfigDir: join(base, 'account') });
  return { repoAccount: account, repoAgent: () => new ClaudeAgent({ connectionId: 'c', ...account() }) };
});
vi.mock('@platform/git/worktree.js', () => ({ removeWorktreeDir: vi.fn(async () => {}) }));
vi.mock('@platform/host/host.js', async () => {
  const fs = await import('node:fs/promises');
  return {
    host: () => ({
      exec: async () => ({ stdout: '', stderr: '' }),
      fs: {
        readFile: (path: string, encoding?: 'utf8') => fs.readFile(path, encoding ?? null),
        writeFile: (path: string, data: string) => fs.writeFile(path, data),
        mkdir: async (path: string, opts?: object) => {
          await fs.mkdir(path, opts);
        },
        rm: (path: string, opts?: object) => fs.rm(path, opts),
        exists: (path: string) =>
          fs.access(path).then(
            () => true,
            () => false,
          ),
      },
    }),
  };
});
vi.mock('@domains/access/accounts.js', () => ({ getUser: async () => ({ id: 'u1', email: 'persona@gmail.com', name: 'Ana Pérez' }) }));
vi.mock('../notify.js', () => ({ handOverMail: vi.fn(async () => {}), sendPortalMails: vi.fn(async () => {}) }));

vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/tienda' }] }));

const { classifyRequest } = await import('../classify.js');
const { stopRequest } = await import('../asker-chat.js');
const { inTurn } = await import('../turn.js');
const { setTimeout: sleep } = await import('node:timers/promises');
const { sweepPortalSessions } = await import('../sessions.js');

// The person writes again, and the request goes back to ronin.
const write = (n: number, text: string) =>
  updateRequest(n, (r) => {
    r.messages.push({ id: r.messages.length + 1, from: 'person', text, images: [], at: '' });
    r.status = 'thinking';
  });
// The agent kept its session where the request's config is.
const keep = (n: number, id: string) =>
  mkdir(join(base, `portal-P-${n}.agent`, 'claude', 'projects', '-repo-portal'), { recursive: true }).then(() =>
    writeFile(join(base, `portal-P-${n}.agent`, 'claude', 'projects', '-repo-portal', `${id}.jsonl`), '{}'),
  );

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  await rm(base, { recursive: true, force: true });
  reads.length = 0;
  next = 0;
  meanwhile = null;
});

describe("a request's reads, in one session of the agent (#841)", () => {
  it('reads it all the first time, then goes on with only what came after its answer', async () => {
    const { number: n } = await createRequest({ userId: 'u1', repo: 'acme/tienda', app: 'web', text: 'Un botón para repetir el pedido', images: [] });
    await updateRequest(n, (r) => {
      r.status = 'thinking';
    });

    await classifyRequest(n);
    const first = (await getRequest(n))!;
    await keep(n, 's-1');
    await write(n, 'En la pantalla de pedidos');
    await classifyRequest(n);
    const second = (await getRequest(n))!;

    expect(reads[0]).toMatchObject({ resumed: false, session: { resume: null, dir: join(base, `portal-P-${n}.agent`, 'claude') } });
    expect(reads[0]!.conversation.map((m) => m.text)).toEqual(['Un botón para repetir el pedido']);
    expect(first.agent).toEqual({ session: 's-1', seen: 2 });
    expect(reads[1]).toMatchObject({ resumed: true, session: { resume: 's-1' } });
    expect(reads[1]!.conversation.map((m) => m.text)).toEqual(['En la pantalla de pedidos']);
    expect(second.agent).toEqual({ session: 's-2', seen: 4 });
  });

  it('reads it all again when the session it had is no longer kept', async () => {
    const { number: n } = await createRequest({ userId: 'u1', repo: 'acme/tienda', app: 'web', text: 'Un botón para repetir el pedido', images: [] });
    await updateRequest(n, (r) => {
      r.status = 'thinking';
    });
    await classifyRequest(n);
    await write(n, 'En la pantalla de pedidos');

    await classifyRequest(n);

    expect(reads[1]).toMatchObject({ resumed: false, session: { resume: null } });
    expect(reads[1]!.conversation).toHaveLength(3);
  });

  it('says nothing of a read the person stopped (#1467)', async () => {
    const { number: n } = await createRequest({ userId: 'u1', repo: 'acme/tienda', app: 'web', text: 'Un filtro', images: [], inDashboard: true });
    meanwhile = () => stopRequest(n).then(() => sleep(100));

    await inTurn(n, () => classifyRequest(n), 10);

    const r = (await getRequest(n))!;
    expect(r.status).toBe('asking');
    expect(r.messages.map((m) => m.from)).toEqual(['person', 'person']);
    expect(r.events ?? []).toEqual([]);
  });

  it("keeps an open request's session, and the tick takes an ended one's", async () => {
    const open = await createRequest({ userId: 'u1', repo: 'acme/tienda', app: 'web', text: 'Uno', images: [] });
    const ended = await createRequest({ userId: 'u1', repo: 'acme/tienda', app: 'web', text: 'Otro', images: [] });
    await updateRequest(ended.number, (r) => {
      r.status = 'cancelled';
    });
    await keep(open.number, 's-1');
    await keep(ended.number, 's-2');

    await sweepPortalSessions();

    const left = await readdir(base);
    expect(left).toEqual([`portal-P-${open.number}.agent`]);
  });
});
