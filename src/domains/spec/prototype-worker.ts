// A spec's prototype (#801) in its own process, launched by the spec's
// conversation when the agent asks for one: the app brought up from the
// base branch (with the earlier prototype's diff, for an adjustment), the
// before, the draft and the after, with the portal's engine (app-run.ts).
// The images and the diff go to the evidence branch, and the conversation
// shows them; the spec's agent hears of it in its next turn.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { evidenceUrl, publishEvidence } from '../product-app/evidence-store.js';
import { makePrototype, PrototypeDeclined, releasePrototypeLock, waitForPrototypeLock, type PrototypeDraft } from '../portal/app-run.js';
import { distinctPairs } from '../portal/prototype.js';
import { knowledgeForRun, saveLearned } from '../knowledge/knowledge.js';
import { branchIdOf } from '../slices/stack.js';
import { getPrototype, updatePrototype, type PrototypeShot, type SpecPrototype } from './prototypes.js';
import { specPrototypeTask } from './prototype-task.js';
import { getSession, type SpecSession } from './store.js';

export interface SpecPrototypeRequest {
  repo: string;
  session: string;
  n: number;
}

const request = workerRequest<SpecPrototypeRequest>();

const fileOf = (session: SpecSession, name: string) => session.files.find((f) => f.path === `${session.specDir}/${name}`)?.content ?? '';

// The pairs worth showing and the diff, to the evidence branch: one commit.
async function publish(session: SpecSession, n: number, draft: PrototypeDraft): Promise<{ shots: PrototypeShot[]; patchUrl: string | null }> {
  const keep = new Set(await distinctPairs(draft));
  const prefix = `specs/${branchIdOf(session.issueKey)}/prototipo-${n}-${Date.now()}`;
  const files: Array<{ src: string; path: string }> = [];
  const meta: Array<Omit<PrototypeShot, 'url'> & { path: string }> = [];
  for (const kind of ['antes', 'despues'] as const) {
    for (const [i, shot] of draft[kind].entries()) {
      if (!keep.has(i)) continue;
      const path = `${prefix}/${kind}-${i + 1}${extname(shot.path).toLowerCase()}`;
      files.push({ src: shot.path, path });
      meta.push({ kind, viewport: shot.viewport, path, ...(shot.nota ? { note: shot.nota } : {}) });
    }
  }

  const tmp = await mkdtemp(join(tmpdir(), 'ronin-spec-prototype-'));
  try {
    const patchPath = `${prefix}/cambio.patch`;
    if (draft.patch.trim()) {
      await writeFile(join(tmp, 'cambio.patch'), draft.patch.endsWith('\n') ? draft.patch : `${draft.patch}\n`);
      files.push({ src: join(tmp, 'cambio.patch'), path: patchPath });
    }
    if (!files.length) return { shots: [], patchUrl: null };

    const sha = await publishEvidence(activeRepo().productRepoPath, files, `prototipo ${n} del spec de ${session.issueKey}`);

    return {
      shots: meta.map(({ path, ...m }) => ({ ...m, url: evidenceUrl(sha, path) })),
      patchUrl: draft.patch.trim() ? evidenceUrl(sha, patchPath) : null,
    };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

async function make(db: Db, session: SpecSession, prototype: SpecPrototype): Promise<void> {
  const appName = session.appName!;
  const from = prototype.fromN !== null ? await getPrototype(db, session.id, prototype.fromN) : null;
  await makePrototype(
    {
      key: `spec-${session.id}-${prototype.n}`.toLowerCase(),
      appName,
      ...(from?.patch ? { startFrom: from.patch } : {}),
      task: async (base) =>
        specPrototypeTask(base, {
          issueKey: session.issueKey,
          ...(session.issueNumber !== null ? { issueNumber: session.issueNumber } : {}),
          ...(session.workId ? { workId: session.workId } : {}),
          n: prototype.n,
          instruction: prototype.instruction,
          spec: fileOf(session, 'spec.md'),
          design: fileOf(session, 'design.md'),
          ...(from ? { from: { n: from.n, message: from.message } } : {}),
          knowledge: await knowledgeForRun(appName, base.outDir),
        }),
    },
    async (draft) => {
      await saveLearned(appName, draft.learned, draft.script ? { script: draft.script } : {}).catch((error) =>
        log.error(`spec ${session.issueKey}: no se pudo guardar la bitácora del prototipo`, error),
      );
      const published = await publish(session, prototype.n, draft);
      await updatePrototype(db, session, prototype.n, {
        status: 'done',
        message: draft.mensaje ?? draft.resumen,
        summary: draft.resumen,
        shots: published.shots,
        patch: draft.patch,
        patchUrl: published.patchUrl,
      });
    },
  );
}

async function main(): Promise<void> {
  const db = getDb();
  if (!db) throw new Error('el prototipo de un spec necesita la base de datos de ronin');
  const session = await getSession(db, request.session);
  const prototype = session && (await getPrototype(db, session.id, request.n));
  if (!session || !prototype || prototype.status !== 'queued') return;

  const tag = `spec ${session.issueKey}, prototipo ${prototype.n}`;
  const failed = (why: string) => updatePrototype(db, session, prototype.n, { status: 'failed', error: why.split('\n')[0]!.slice(0, 500) });
  if (!session.appName) {
    await failed('el spec no tiene una aplicación en la que armarlo');
    return;
  }

  await withProductRepo(request.repo, async () => {
    if (!(await waitForPrototypeLock())) {
      await failed('esperó horas a que terminara otro prototipo en este repositorio. Se puede volver a pedir más tarde');
      return;
    }
    try {
      await updatePrototype(db, session, prototype.n, { status: 'running' });
      await make(db, session, prototype);
      log.info(`${tag}: listo`);
    } catch (error) {
      log.error(`${tag}: falló`, error);
      await failed(error instanceof PrototypeDeclined ? error.message : `no se pudo armar: ${(error as Error).message}`);
    } finally {
      await releasePrototypeLock();
    }
  });
}

runWorker(`spec-prototype ${request.session}#${request.n}`, main);
