import { readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '@platform/db/db.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import { log } from '@platform/logger.js';
import type { SpecSession } from './store.js';
import type { SpecOps, SpecPrototype } from './types.js';
import { getPrototype, savePrototypeVersion, updatePrototype } from './prototypes.js';
import { prototypeFile, prototypeText } from './prototype-text.js';

// The prototypes of a spec's conversation (#931), made in its process: an
// agent of its own, of the fast tier, that stays up while it's used, writes
// each one as HTML and CSS in the spec's folder (assets/prototipo-N.html),
// after the app's DESIGN.md, without bringing the app up. Each change is a
// version of the same file, kept in the database for the dashboard. One at
// a time; the spec's conversation goes on meanwhile.

// Bigger than this, it's not a prototype.
const MAX_HTML = 500_000;

export interface PrototypeAgent {
  ask(text: string, onStep: (line: string) => void): Promise<TurnResult>;
  stop(): Promise<void>;
}

export interface PrototyperInit {
  db: Db;
  session: SpecSession;
  // The checkout's folder: the agent works in it, as the spec's agent.
  dir: string;
  agent: PrototypeAgent;
  ops: Pick<SpecOps, 'snapshot' | 'changedPaths' | 'restore'>;
  // The app's folder in the repo, when the spec has an app.
  appPath: string | null;
  notice(text: string): Promise<void>;
}

export class SpecPrototyper {
  private queue: number[] = [];
  private running: Promise<void> | null = null;
  private warned = false;

  constructor(private readonly p: PrototyperInit) {}

  // Makes prototype n (its next version), after the ones before it.
  request(n: number): void {
    if (!this.queue.includes(n)) this.queue.push(n);
    this.running ??= this.drain().finally(() => (this.running = null));
  }

  // Until the ones asked are made.
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  async stop(): Promise<void> {
    this.queue = [];
    await this.p.agent.stop().catch(() => {});
  }

  private async drain(): Promise<void> {
    for (let n = this.queue.shift(); n !== undefined; n = this.queue.shift()) {
      const p = await getPrototype(this.p.db, this.p.session.id, n);
      if (p && (p.status === 'queued' || p.status === 'running')) await this.make(p);
    }
  }

  private async make(p: SpecPrototype): Promise<void> {
    const { db, session, dir, agent, ops } = this.p;
    const file = prototypeFile(session.specDir, p.n);
    try {
      await updatePrototype(db, session, p.n, { status: 'running' });
      const design = await this.design();
      if (!design && !this.warned) {
        this.warned = true;
        await this.p.notice('La aplicación no tiene un DESIGN.md: el prototipo sigue su CSS. Con uno, sale más rápido y más parecido.');
      }

      const before = await ops.snapshot();
      const result = await agent.ask(
        prototypeText({
          n: p.n,
          file,
          specDir: session.specDir,
          instruction: p.instruction,
          requestedBy: p.requestedBy,
          version: p.version,
          appName: session.appName,
          design,
          appPath: this.p.appPath,
        }),
        () => {},
      );
      // What it wrote outside the spec's folder goes: the spec's agent may be writing in it.
      const outside = (await ops.changedPaths(before, await ops.snapshot())).filter((path) => !path.startsWith(`${session.specDir}/`));
      if (outside.length) await ops.restore(before, outside);
      if (!result.ok) throw new Error(result.reply.split('\n')[0] || 'el agente no respondió');

      const html = await readFile(join(dir, file), 'utf8').catch(() => '');
      if (!html.trim()) throw new Error(`no escribió ${file}`);
      if (html.length > MAX_HTML) throw new Error('el prototipo pasa de 500 KB');
      const version = await savePrototypeVersion(db, session, p.n, { html, message: result.reply.trim().slice(0, 2000) || null });
      log.info(`spec ${session.issueKey}: prototipo ${p.n} v${version}, ${Math.round(result.durationMs / 1000)} s`);
    } catch (error) {
      const why = (error as Error).message.split('\n')[0]!;
      log.error(`spec ${session.issueKey}: el prototipo ${p.n} no salió`, error);
      await updatePrototype(db, session, p.n, { status: p.version > 0 ? 'done' : 'failed', error: why }).catch(() => {});
    }
  }

  // The app's design guide: in its folder, or at the repo's root.
  private async design(): Promise<string | null> {
    const folder = (this.p.appPath ?? '.').replace(/^\.\/?/, '').replace(/\/+$/, '');
    for (const path of [...(folder ? [`${folder}/DESIGN.md`] : []), 'DESIGN.md']) {
      if (
        await access(join(this.p.dir, path)).then(
          () => true,
          () => false,
        )
      )
        return path;
    }

    return null;
  }
}
