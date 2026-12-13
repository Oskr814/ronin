import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

// A meeting is a conversation (#841): the team asks ronin to adjust what it
// proposed, and ronin reads it again resuming the session that read the
// notes, told only what was asked. Invented data.
useTestDb(['meetings', 'quotas', 'repo_state', 'locks', 'lock_waits', 'runs', 'settings_log']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const base = join(tmpdir(), `ronin-meeting-session-${process.pid}`);
interface Read {
  adjust?: Array<{ by: string; text: string }>;
  resumed?: boolean;
  previous?: unknown;
  session: { resume: string | null; dir: string };
}
const reads: Read[] = [];
let next = 0;
let reply: Record<string, unknown> = {};
vi.mock('@platform/agents/agent-task.js', () => ({
  runAgentTask: vi.fn(async (task: Record<string, any>) => {
    reads.push({
      adjust: task.adjust,
      resumed: task.resumed,
      previous: task.previousPath ? JSON.parse(await readFile(task.previousPath, 'utf8')) : undefined,
      session: { resume: task.session.resume, dir: task.session.dir },
    });
    await task.session.onSession(`s-${++next}`);
    await writeFile(task.outputPath as string, JSON.stringify({ ...ANSWER, ...reply }));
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
        readFile: (path: string, encoding?: 'utf8') => fs.readFile(path, encoding),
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
vi.mock('@platform/linear/linear-api.js', () => ({ linearKey: () => null, teamContext: async () => null }));
vi.mock('@domains/model/tracker-work.js', () => ({ otherTracker: async () => null }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({
  issuesOf: async () => {
    throw new IntegrationError('not_found', 'sin integración de issues');
  },
}));
const sendMail = vi.fn(async () => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: () => sendMail() }));
vi.mock('@platform/notify/notifications.js', () => ({ teamTo: async () => ['equipo@example.com'] }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/tienda' }] }));

const { askAdjustment, createMeeting, getMeeting, updateMeeting } = await import('../meetings.js');
const { extractPasted } = await import('../extract.js');
const { readMeeting } = await import('../read.js');
const { sweepMeetingSessions } = await import('../sessions.js');

const NOTES = 'Exportar pedidos a Excel.\n\nFiltrar pedidos por sucursal.';
const ANSWER = {
  resumen: 'Dos reportes.',
  proyectos: [],
  issues: [
    { titulo: 'Exportar pedidos a Excel', descripcion: 'Un botón.', por_que: 'Nuevo.', citas: [1] },
    { titulo: 'Filtrar por sucursal', descripcion: 'Un filtro.', por_que: 'Nuevo.', citas: [2] },
  ],
  comentarios: [],
  descartado: [],
};

// The agent kept its session where the meeting's config is.
const keep = (n: number, id: string) =>
  mkdir(join(base, `meeting-R-${n}.agent`, 'claude', 'projects', '-repo-meeting'), { recursive: true }).then(() =>
    writeFile(join(base, `meeting-R-${n}.agent`, 'claude', 'projects', '-repo-meeting', `${id}.jsonl`), '{}'),
  );
const meeting = () => createMeeting({ repo: 'acme/tienda', by: 'oskr814', title: 'Reportes', notes: extractPasted(NOTES) });

beforeEach(async () => {
  await rm(config.meetings.dataDir, { recursive: true, force: true });
  await rm(base, { recursive: true, force: true });
  reads.length = 0;
  next = 0;
  reply = {};
  sendMail.mockClear();
});

describe("a meeting's readings, in one session of the agent (#841)", () => {
  it('reads the notes, then goes on with only the adjustment the team asked for', async () => {
    const { number: n } = await meeting();
    await readMeeting(n);
    await keep(n, 's-1');
    reply = { issues: [{ ...ANSWER.issues[0], titulo: 'Exportar pedidos a Excel, por sucursal' }], respuesta: 'Junté los dos en uno.' };

    const asked = await askAdjustment(n, 'oskr814', 'Junta los dos issues en uno');
    await readMeeting(n);

    const after = (await getMeeting(n))!;
    expect(asked).toBe(true);
    expect(reads[0]).toMatchObject({ session: { resume: null, dir: join(base, `meeting-R-${n}.agent`, 'claude') } });
    expect(reads[0]!.adjust).toBeUndefined();
    expect(reads[1]).toMatchObject({ resumed: true, adjust: [{ by: 'oskr814', text: 'Junta los dos issues en uno' }], session: { resume: 's-1' } });
    expect(reads[1]!.previous).toBeUndefined();
    expect(after.status).toBe('review');
    expect(after.proposals!.issues.map((i) => i.title)).toEqual(['Exportar pedidos a Excel, por sucursal']);
    expect(after.messages!.map((m) => [m.from, m.text])).toEqual([
      ['person', 'Junta los dos issues en uno'],
      ['ronin', 'Junté los dos en uno.'],
    ]);
    expect(after.agent).toEqual({ session: 's-2', seen: 2 });
    expect(after.events.map((e) => e.kind)).toEqual(['uploaded', 'read', 'mail', 'adjust', 'read']);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('gives a new session what it proposed before when the one that read the notes is gone', async () => {
    const { number: n } = await meeting();
    await readMeeting(n);
    await askAdjustment(n, 'oskr814', 'Quita el filtro');

    await readMeeting(n);

    expect(reads[1]).toMatchObject({ resumed: false, adjust: [{ text: 'Quita el filtro' }], session: { resume: null } });
    expect(reads[1]!.previous).toMatchObject({ issues: [{ title: 'Exportar pedidos a Excel' }, { title: 'Filtrar por sucursal' }] });
    expect((await getMeeting(n))!.messages!.at(-1)).toMatchObject({ from: 'ronin', text: 'Ajusté lo propuesto.' });
  });

  it('is not adjusted once something of it was created, nor after review', async () => {
    const { number: n } = await meeting();
    await readMeeting(n);
    await updateMeeting(n, (m) => {
      m.results = { i1: { ok: true, url: 'https://github.com/acme/tienda/issues/9', number: 9, by: 'oskr814', at: '' } };
    });
    const created = await askAdjustment(n, 'oskr814', 'Otro ajuste');
    await updateMeeting(n, (m) => {
      m.results = {};
      m.status = 'discarded';
    });

    const discarded = await askAdjustment(n, 'oskr814', 'Otro ajuste');

    expect([created, discarded]).toEqual([false, false]);
    expect((await getMeeting(n))!.messages).toBeUndefined();
  });

  it("keeps the session of one under review, and the tick takes a finished one's", async () => {
    const open = await meeting();
    const done = await createMeeting({
      repo: 'acme/tienda',
      by: 'oskr814',
      notes: extractPasted('Otra reunión, sobre el inventario de las sucursales y sus traslados.'),
    });
    await updateMeeting(done.number, (m) => {
      m.status = 'done';
    });
    await keep(open.number, 's-1');
    await keep(done.number, 's-2');

    await sweepMeetingSessions();

    expect(await readdir(base)).toEqual([`meeting-R-${open.number}.agent`]);
  });
});
