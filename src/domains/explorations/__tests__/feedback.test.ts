import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let base = '';
// The repo's issues are GitHub's: the exploration opens GitHub issues (#501, B7e).
const delegateRepoIssue = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock('@domains/model/tracker-work.js', () => ({
  otherTracker: async () => null,
  workByKey: async () => null,
  createTrackerWork: vi.fn(),
  delegateRepoIssue: (...args: unknown[]) => delegateRepoIssue(...args),
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', worktreeBasePath: base }) }));
vi.mock('@platform/config/config.js', () => ({
  config: { githubLogin: 'ronin-agent', worktreeBaseRef: 'origin/main', exploreTimezone: 'America/Tegucigalpa' },
}));
// What these tests watch of GitHub: the issues ronin opens (through the
// issues integration, numbered-issues.ts), its replies and its 👀. The PR
// goes through the code integration (change.ts, tested on its own against
// the fake one).
const gh = vi.hoisted(() => ({
  hasBotReaction: vi.fn(),
  createIssue: vi.fn(),
  replyToComment: vi.fn(),
  addReaction: vi.fn(),
}));
vi.mock('@platform/integrations/registry/numbered-issues.js', () => {
  const ref = (n: number) => ({ connectionId: 'github', kind: 'work', id: `northwind/shoppingcart#${n}` });
  const createAs = async (work: { title: string; body: string }) => {
    const made = (await gh.createIssue(work.title, work.body)) as { number: number; url: string };
    return { key: `northwind/shoppingcart#${made.number}`, ref: ref(made.number), url: made.url };
  };
  const actor = { profile: 'service_account', distinctActor: true, identity: null };
  return { numberedIssues: async () => ({ project: { repo: 'northwind/shoppingcart' }, ref, issues: { actor, createAs } }) };
});
// Closing an issue goes through the issues integration (tracker.ts, tested
// on its own against Postgres and the fake one).
const trk = vi.hoisted(() => ({ closeExplorationIssue: vi.fn() }));
vi.mock('../tracker.js', async (importOriginal) => ({ ...(await importOriginal<object>()), ...trk }));
const chg = vi.hoisted(() => ({
  fileComments: vi.fn(),
  generalComments: vi.fn(),
  markExplorationReady: vi.fn(),
  mergeApproved: vi.fn(),
  approvers: vi.fn(),
}));
vi.mock('../change.js', async (importOriginal) => ({ ...(await importOriginal<object>()), ...chg }));
const actions = vi.hoisted(() => ({ value: [] as unknown[], tasks: [] as any[] }));

// Done-ness lives in the local state now (processed-comments.ts, tested on
// its own); here it's still read off the 👀, as these tests set it up.
vi.mock('@platform/state/processed-comments.js', () => {
  const done = async (c: { id: number; kind: string; reactionsEyes: number }) => c.reactionsEyes > 0 && Boolean(await gh.hasBotReaction(c.id, c.kind, 'ronin'));
  return {
    unprocessed: async <T extends { id: number; kind: string; reactionsEyes: number }>(cs: T[]) => {
      const flags = await Promise.all(cs.map(done));
      return cs.filter((_, i) => !flags[i]);
    },
    isProcessed: async (c: { id: number; kind: string; reactionsEyes: number }) => (await gh.hasBotReaction(c.id, c.kind, 'ronin')) || done(c),
    markProcessed: (c: { id: number; kind: string }) => gh.addReaction(c.id, c.kind, 'eyes'),
  };
});
vi.mock('@platform/agents/agent-task.js', () => ({
  runAgentTask: async (task: { outputPath: string }) => {
    actions.tasks.push(task);
    return writeFile(task.outputPath, JSON.stringify({ acciones: actions.value }));
  },
}));
vi.mock('@domains/runtime/app.js', () => ({ ensureAppWorktree: async () => '/code' }));
vi.mock('../run.js', () => ({}));
vi.mock('../redo.js', () => ({ redoAfterImages: vi.fn() }));
vi.mock('../inventory.js', () => ({ explorationOutDir: () => join(base, 'out') }));
const prMod = vi.hoisted(() => ({ commitAndPush: vi.fn(), upsertExplorationPr: vi.fn(), openFindingIssues: vi.fn() }));
vi.mock('../pr.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pr.js')>()),
  ensureBatchWorktree: async () => join(base, 'batch'),
  commitAndPush: (...a: unknown[]) => prMod.commitAndPush(...a),
  upsertExplorationPr: (...a: unknown[]) => prMod.upsertExplorationPr(...a),
  openFindingIssues: (...a: unknown[]) => prMod.openFindingIssues(...a),
}));
// The team's decisions from the tablero (#446): none, unless a test says.
const decisions = vi.hoisted(() => ({ listDecisions: vi.fn(async () => [] as unknown[]), markApplied: vi.fn(async () => {}) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@domains/knowledge/decisions.js', () => decisions);
// Nothing asked on the findings from the tablero, unless a test says.
const asked = vi.hoisted(() => ({ ficha: [] as unknown[], general: [] as unknown[], settled: [] as unknown[][], answered: [] as unknown[][] }));
vi.mock('@platform/commands/mentions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/commands/mentions.js')>()),
  tableroFichaComments: async () => asked.ficha,
  tableroGeneralComments: async () => asked.general,
  claimTableroMentions: async (list: unknown[]) => list,
  releaseTableroMentions: async () => {},
  settleTableroMention: async (...args: unknown[]) => void asked.settled.push(args),
  replyToAsker: async (n: number, c: { id: number; kind: string }, body: string) =>
    c.kind === 'command' ? asked.answered.push([c.id, body]) : gh.replyToComment(n, c, body),
}));
const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (...a: unknown[]) => spawn(...a),
}));

import { processExplorationPr } from '../flow.js';
import { ensureMemoryDir, loadMemory, memoryDirFor, writeFinding } from '../memory.js';
import type { Finding } from '../types.js';

const memoryDir = () => memoryDirFor(join(base, 'batch'), 'backoffice');
const pr = (overrides: Record<string, unknown> = {}) =>
  ({ number: 794, branch: 'ronin/exploration/2026-10-12', draft: false, approved: false, body: '', ...overrides }) as any;

function finding(id: string, titulo: string): Finding {
  return {
    id,
    tipo: 'hallazgo',
    titulo,
    funcion: 'pedidos.agregar',
    senal: 'bug',
    gravedad: 'bug',
    charter: 'camino-feliz',
    viewport: 'desktop',
    rol: 'Sales',
    semilla: 1,
    fecha: '2026-10-12',
    estado: 'propuesto',
    huella: `pedidos.agregar|${id}|x`,
    body: `## ${titulo}\n\n### Propuesta\n\nMostrar un aviso\n\n**Después**: botón\n\n<img src="u" alt="botón" width="720">\n`,
  };
}

function comment(id: number, findingId: string, body: string, extra: Record<string, unknown> = {}) {
  return { id, path: `docs/exploration/backoffice/findings/${findingId}-x.md`, body, authorLogin: 'Oskr814', reactionsEyes: 0, ...extra };
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'ronin-feedback-'));
  vi.spyOn(process, 'cwd').mockReturnValue(base);
  for (const f of Object.values(gh)) f.mockReset();
  for (const f of Object.values(chg)) f.mockReset();
  chg.approvers.mockResolvedValue(['Oskr814']);
  for (const f of Object.values(prMod)) f.mockReset();
  chg.generalComments.mockResolvedValue([]);
  Object.assign(asked, { ficha: [], general: [], settled: [], answered: [] });
  spawn.mockReset().mockReturnValue({ pid: 1, unref: () => {} });
  actions.tasks = [];
  gh.createIssue.mockResolvedValue({ number: 795, url: 'u' });
  trk.closeExplorationIssue.mockReset().mockResolvedValue(true);
  gh.replyToComment.mockResolvedValue(undefined);
  gh.addReaction.mockResolvedValue(undefined);
  prMod.commitAndPush.mockResolvedValue(true);
  await ensureMemoryDir(memoryDir());
  await writeFinding(memoryDir(), finding('F-0002', 'La búsqueda falla en silencio'));
  await writeFinding(memoryDir(), finding('F-0003', 'Cambiar de cliente pierde el pedido'));
  return () => rm(base, { recursive: true, force: true });
});

describe('processExplorationPr feedback', () => {
  it('edits a finding and hands the after image to the worker', async () => {
    chg.fileComments.mockResolvedValue([comment(11, 'F-0002', 'el botón del después está desalineado')]);
    actions.value = [
      {
        commentId: 11,
        accion: 'editar',
        titulo: 'Un error de búsqueda parece "sin coincidencias"',
        propuesta: 'Mostrar el error con reintentar',
        rehacerDespues: 'alinear Agregar',
        respuesta: 'Corregí la propuesta',
      },
    ];

    await processExplorationPr(pr());

    const memory = await loadMemory(memoryDir());
    const edited = memory.findings.find((f) => f.id === 'F-0002')!;
    expect(edited.titulo).toBe('Un error de búsqueda parece "sin coincidencias"');
    const files = await readdir(join(memoryDir(), 'findings'));
    expect(files.filter((f) => f.startsWith('F-0002'))).toHaveLength(1);
    const body = await readFile(
      join(
        memoryDir(),
        'findings',
        files.find((f) => f.startsWith('F-0002'))!,
      ),
      'utf8',
    );
    expect(body).toContain('## Un error de búsqueda parece "sin coincidencias"');
    expect(body).toContain('### Propuesta\n\nMostrar el error con reintentar\n');
    expect(body).toContain('**Después**: botón');
    expect(gh.replyToComment).toHaveBeenCalledWith(794, { id: 11, kind: 'review' }, 'Corregí la propuesta');
    const request = JSON.parse(spawn.mock.calls[0][1].at(-1));
    expect(request.redo).toEqual({
      prNumber: 794,
      batch: '2026-10-12',
      items: [{ app: 'backoffice', findingId: 'F-0002', instruction: 'alinear Agregar', commentId: 11 }],
    });
    expect(chg.mergeApproved).not.toHaveBeenCalled();
  });

  it('opens the issue a comment asks for and says its number', async () => {
    chg.fileComments.mockResolvedValue([comment(12, 'F-0003', 'creá un issue para el endpoint nuevo')]);
    actions.value = [
      {
        commentId: 12,
        accion: 'crear-issue',
        issue: { titulo: 'Endpoint con la info mínima del cliente', cuerpo: 'Para @alguien: nombre, teléfono' },
        respuesta: 'Listo',
      },
    ];

    await processExplorationPr(pr());

    const [title, body, assignees] = gh.createIssue.mock.calls[0];
    // Handed to ronin in the model, which assigns it where it can (#838).
    expect(delegateRepoIssue).toHaveBeenCalledWith('northwind/shoppingcart', 795, expect.objectContaining({ origin: 'exploration' }));
    expect(title).toBe('Endpoint con la info mínima del cliente');
    expect(body).toContain('Para alguien: nombre, teléfono');
    expect(body).toContain('ficha F-0003 del pull request de exploración #794');
    expect(assignees).toBeUndefined();
    expect(gh.replyToComment.mock.calls[0][2]).toBe('Listo\n\nAbrí #795 y me lo asigné.');
    expect(spawn).not.toHaveBeenCalled();
  });

  // #446: asked on a finding from the tablero, answered there, not on GitHub.
  it('applies what was asked on a finding from the tablero, with the earlier comments as its conversation, and answers it there', async () => {
    chg.fileComments.mockResolvedValue([{ ...comment(12, 'F-0003', 'esto pasa también en mobile'), createdAt: '2026-10-24T10:00:00Z' }]);
    asked.ficha = [
      {
        id: 7,
        kind: 'command',
        path: 'docs/exploration/backoffice/findings/F-0003-x.md',
        body: 'creá un issue para el endpoint nuevo',
        authorLogin: 'ana-dev',
        reactionsEyes: 0,
        createdAt: '2026-10-24T11:00:00Z',
      },
    ];
    actions.value = [
      { commentId: 7, accion: 'crear-issue', issue: { titulo: 'Endpoint nuevo', cuerpo: 'Con el cliente' }, respuesta: 'Listo' },
      { commentId: 12, accion: 'responder', respuesta: 'Sí, también.' },
    ];

    await processExplorationPr(pr());

    const task = actions.tasks[0];
    const fromTablero = task.comments.find((c: { commentId: number }) => c.commentId === 7);
    expect(fromTablero.conversacion.map((c: { texto: string }) => c.texto)).toEqual(['esto pasa también en mobile']);
    expect(asked.answered).toEqual([[7, 'Listo\n\nAbrí #795 y me lo asigné.']]);
    expect(gh.replyToComment).toHaveBeenCalledWith(794, { id: 12, kind: 'review' }, 'Sí, también.');
    expect(asked.settled).toEqual([[{ id: 7, kind: 'command' }]]);
    expect(gh.addReaction).toHaveBeenCalledWith(12, 'review', 'eyes');
    expect(gh.addReaction).not.toHaveBeenCalledWith(7, expect.anything(), expect.anything());
  });

  it('marks an old draft ready, and merges an approved PR into issues', async () => {
    chg.fileComments.mockResolvedValue([]);
    await processExplorationPr(pr({ draft: true, branch: 'ronin/exploration/2026-W42' }));
    expect(chg.markExplorationReady).toHaveBeenCalledWith(794);
    expect(chg.mergeApproved).not.toHaveBeenCalled();

    await processExplorationPr(pr({ approved: true }));
    expect(chg.mergeApproved).toHaveBeenCalledWith(794);
    expect(prMod.openFindingIssues).toHaveBeenCalled();
  });

  it('marks the findings still standing approved, commits them and only then merges', async () => {
    chg.fileComments.mockResolvedValue([]);
    const rejected = { ...finding('F-0004', 'Ya cubierto'), estado: 'rechazado' as const, motivo: 'ya está' };
    await writeFinding(memoryDir(), rejected);
    const order: string[] = [];
    prMod.commitAndPush.mockImplementation(async () => (order.push('commit'), true));
    chg.mergeApproved.mockImplementation(async () => void order.push('merge'));

    await processExplorationPr(pr({ approved: true }));

    const estados = Object.fromEntries((await loadMemory(memoryDir())).findings.map((f) => [f.id, f.estado]));
    expect(estados).toEqual({ 'F-0002': 'aprobado', 'F-0003': 'aprobado', 'F-0004': 'rechazado' });
    // Who approved the PR is who approved them; one rejected before keeps its own.
    const revisores = Object.fromEntries((await loadMemory(memoryDir())).findings.map((f) => [f.id, f.revisor]));
    expect(revisores).toEqual({ 'F-0002': 'Oskr814', 'F-0003': 'Oskr814', 'F-0004': undefined });
    expect(order).toEqual(['commit', 'merge']);
    expect(prMod.commitAndPush.mock.calls[0][2].fallback.es).toBe('aprobar F-0002, F-0003 del pull request #794');
    expect(prMod.upsertExplorationPr).toHaveBeenCalled();
  });
});

describe('processExplorationPr — decisions from the tablero (#446)', () => {
  it('writes the rejections the team decided before approving the rest, in the same commit, and closes their issues', async () => {
    chg.fileComments.mockResolvedValue([]);
    await writeFinding(memoryDir(), { ...finding('F-0003', 'Cambiar de cliente pierde el pedido'), issue: 801 });
    decisions.listDecisions.mockResolvedValueOnce([
      {
        ficha: 'backoffice/F-0003',
        decision: 'rechazar',
        reason: 'Lo resolvemos con otra ficha',
        by: 'beto-dev',
        at: '2026-10-24T15:00:00.000Z',
        applied: false,
      },
      { ficha: 'backoffice/F-0002', decision: 'aprobar', reason: null, by: 'ana-dev', at: '2026-10-24T15:01:00.000Z', applied: false },
    ]);

    await processExplorationPr(pr({ approved: true }));

    const memory = await loadMemory(memoryDir());
    expect(Object.fromEntries(memory.findings.map((f) => [f.id, [f.estado, f.revisor]]))).toEqual({
      'F-0002': ['aprobado', 'Oskr814'],
      'F-0003': ['rechazado', 'beto-dev'],
    });
    expect(await readFile(join(memoryDir(), 'knowledge.md'), 'utf8')).toContain('Lo resolvemos con otra ficha (F-0003, rechazada en #794)');
    expect(prMod.commitAndPush).toHaveBeenCalledTimes(1);
    expect(prMod.commitAndPush.mock.calls[0][2].fallback.es).toBe('aprobar F-0002 y rechazar F-0003 del pull request #794');
    expect(decisions.markApplied).toHaveBeenCalledWith({}, 'northwind/shoppingcart', 794, ['backoffice/F-0003', 'backoffice/F-0002']);
    expect(trk.closeExplorationIssue).toHaveBeenCalledWith(801, expect.stringContaining('Lo resolvemos con otra ficha'));
    expect(chg.mergeApproved).toHaveBeenCalledWith(794);
  });
});

describe('processExplorationPr feedback — threads and earlier conversation', () => {
  it('handles a reply inside a thread when it mentions ronin, and ignores one that does not', async () => {
    chg.fileComments.mockResolvedValue([
      comment(10, 'F-0003', 'esto no aplica', { reactionsEyes: 1 }),
      comment(11, 'F-0003', 'ronin ya respondió', { authorLogin: 'ronin-agent', inReplyToId: 10 }),
      comment(12, 'F-0003', 'coincido con lo de arriba', { authorLogin: 'otra', inReplyToId: 10 }),
      comment(13, 'F-0003', '@ronin-agent creá un issue para el endpoint', { inReplyToId: 10 }),
    ]);
    gh.hasBotReaction.mockImplementation(async (id: number) => id === 10);
    actions.value = [{ commentId: 13, accion: 'crear-issue', issue: { titulo: 'Endpoint', cuerpo: 'x' }, respuesta: 'Listo' }];

    await processExplorationPr(pr({ approved: false }));

    expect(actions.tasks[0].comments.map((c: any) => c.commentId)).toEqual([13]);
    expect(gh.createIssue).toHaveBeenCalled();
    expect(gh.replyToComment).toHaveBeenCalledWith(794, { id: 13, kind: 'review' }, 'Listo\n\nAbrí #795 y me lo asigné.');
  });

  it('gives the agent what was said before on the same finding, across threads', async () => {
    chg.fileComments.mockResolvedValue([
      comment(20, 'F-0002', 'el botón Agregar del después está desalineado', { reactionsEyes: 1 }),
      comment(21, 'F-0002', 'propongo items-start en la fila', { authorLogin: 'ronin-agent', inReplyToId: 20 }),
      comment(22, 'F-0003', 'otra ficha', { reactionsEyes: 1 }),
      comment(30, 'F-0002', '@ronin-agent vuelve a generar el después con la corrección'),
    ]);
    gh.hasBotReaction.mockImplementation(async (id: number) => id !== 30);
    actions.value = [];

    await processExplorationPr(pr());

    const sent = actions.tasks[0].comments;
    expect(sent.map((c: any) => c.commentId)).toEqual([30]);
    expect(sent[0].conversacion).toEqual([
      { autor: 'persona', texto: 'el botón Agregar del después está desalineado', mismoHilo: false },
      { autor: 'ronin', texto: 'propongo items-start en la fila', mismoHilo: false },
    ]);
  });
});

describe('processExplorationPr feedback — general comments', () => {
  const general = (id: number, body: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind: 'issue',
    body,
    authorLogin: 'Oskr814',
    reactionsEyes: 0,
    ...extra,
  });

  it('rejects the findings a general comment covers, notes it in the knowledge, and answers before merging', async () => {
    chg.fileComments.mockResolvedValue([]);
    chg.generalComments.mockResolvedValue([
      general(40, 'sin mención, entre nosotros'),
      general(41, '@ronin-agent los de mobile se resuelven con F-0003, que no se vuelvan a proponer'),
      general(42, 'ronin respondió', { authorLogin: 'ronin-agent' }),
    ]);
    actions.value = [
      {
        commentId: 41,
        fichas: [{ app: 'backoffice', findingId: 'F-0002', accion: 'rechazar', motivo: 'Se resuelve con F-0003 mientras no haya soporte móvil' }],
        conocimiento: [{ app: 'backoffice', texto: 'Mientras no haya soporte móvil, no proponer arreglos de mobile' }],
        respuesta: 'Rechacé F-0002 y lo anoté',
      },
    ];

    await processExplorationPr(pr({ approved: true }));

    const task = actions.tasks[0];
    expect(task.comments).toEqual([]);
    expect(task.general.map((g: any) => g.commentId)).toEqual([41]);
    expect(task.general[0].conversacion.map((m: any) => m.texto)).toEqual(['sin mención, entre nosotros']);
    expect(task.fichas.map((f: any) => `${f.app}/${f.id}`)).toEqual(['backoffice/F-0002', 'backoffice/F-0003']);
    const memory = await loadMemory(memoryDir());
    expect(memory.findings.find((f) => f.id === 'F-0002')).toMatchObject({ estado: 'rechazado', revisor: 'Oskr814', revisado: expect.any(String) });
    expect(memory.findings.find((f) => f.id === 'F-0003')!.estado).toBe('aprobado');
    expect(memory.knowledge).toContain('Mientras no haya soporte móvil, no proponer arreglos de mobile (pedido en #794)');
    expect(prMod.commitAndPush.mock.calls[0][2].description).toContain('added to the backoffice knowledge file');
    expect(gh.replyToComment).toHaveBeenCalledWith(794, { id: 41, kind: 'issue' }, 'Rechacé F-0002 y lo anoté');
    expect(gh.addReaction).toHaveBeenCalledWith(41, 'issue', 'eyes');
    expect(chg.mergeApproved).toHaveBeenCalledWith(794);
    expect(trk.closeExplorationIssue).not.toHaveBeenCalled();
  });

  it('closes the issue of a rejected finding that already had one, after committing the rejection', async () => {
    await writeFinding(memoryDir(), { ...finding('F-0002', 'La búsqueda falla en silencio'), issue: 837 });
    chg.fileComments.mockResolvedValue([]);
    chg.generalComments.mockResolvedValue([general(41, '@ronin-agent F-0002 no se va a atender')]);
    actions.value = [
      {
        commentId: 41,
        fichas: [{ app: 'backoffice', findingId: 'F-0002', accion: 'rechazar', motivo: 'No se van a atender ediciones concurrentes' }],
        respuesta: 'Listo',
      },
    ];

    await processExplorationPr(pr());

    expect(trk.closeExplorationIssue).toHaveBeenCalledTimes(1);
    expect(trk.closeExplorationIssue).toHaveBeenCalledWith(
      837,
      expect.stringContaining('la ficha F-0002 se rechazó en el pull request de exploración #794. Motivo: No se van a atender ediciones concurrentes'),
    );
    expect(prMod.commitAndPush.mock.invocationCallOrder[0]).toBeLessThan(trk.closeExplorationIssue.mock.invocationCallOrder[0]);
  });

  it('skips a general comment it already reacted to', async () => {
    chg.fileComments.mockResolvedValue([]);
    chg.generalComments.mockResolvedValue([general(41, '@ronin-agent los de mobile no', { reactionsEyes: 1 })]);
    gh.hasBotReaction.mockResolvedValue(true);

    await processExplorationPr(pr());

    expect(actions.tasks).toHaveLength(0);
  });

  it('hands an after image asked for in a general comment to the worker, answered as a general comment', async () => {
    chg.fileComments.mockResolvedValue([]);
    chg.generalComments.mockResolvedValue([general(43, '@ronin-agent en F-0003 el botón quedó corrido')]);
    actions.value = [{ commentId: 43, fichas: [{ findingId: 'F-0003', accion: 'editar', rehacerDespues: 'alinear el botón' }], respuesta: 'Lo corrijo' }];

    await processExplorationPr(pr());

    const request = JSON.parse(spawn.mock.calls[0][1].at(-1));
    expect(request.redo.items).toEqual([{ app: 'backoffice', findingId: 'F-0003', instruction: 'alinear el botón', commentId: 43, kind: 'issue' }]);
  });
});

describe('exploration commit changes', async () => {
  const { runCommitChange, feedbackCommitChange, redoCommitChange, idList } = await import('../flow.js');

  it('lists a few ids and ranges many', () => {
    expect(idList(['F-0002', 'F-0001'])).toBe('F-0001, F-0002');
    expect(idList(['F-0001', 'F-0002', 'F-0003', 'F-0008'])).toBe('F-0001–F-0008');
  });

  it('describes what a run, a feedback pass and a redo changed, with fallbacks in both languages', () => {
    const run = runCommitChange('webapp', 'r1', [{ id: 'F-0001', titulo: 'El owner se elimina', gravedad: 'bug' }]);
    expect(run.description).toContain('- F-0001 [bug] El owner se elimina');
    expect(run.fallback).toEqual({ en: 'add 1 webapp finding (F-0001)', es: 'agregar 1 hallazgo de webapp (F-0001)' });

    const feedback = feedbackCommitChange(351, [
      { findingId: 'F-0003', titulo: 'Formulario', kind: 'rechazada', detail: 'ya cubierto' },
      { findingId: 'F-0005', titulo: 'Botón', kind: 'editada', detail: 'new title "x"', redo: true },
    ]);
    expect(feedback.description).toContain('- F-0005 ("Botón") edited: new title "x" (its after image will be redone)');
    expect(feedback.fallback).toEqual({
      en: 'reject F-0003 and update F-0005 from PR #351 review',
      es: 'rechazar F-0003 y corregir F-0005 según la review del pull request #351',
    });

    expect(redoCommitChange([{ id: 'F-0006', titulo: 'Cola' }]).fallback.en).toBe('redo the after image of F-0006');
  });
});
