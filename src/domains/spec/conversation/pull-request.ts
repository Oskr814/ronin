import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { listMessages, RONIN, updateSession, type SpecMessage, type SpecSession } from '../store.js';
import { checkText, prBody, sectionOf } from '../turn.js';
import type { ReadAnswer, SpecOps } from '../types.js';
import { PR_NOTE } from '../pr.js';

// A spec's pull request, from its conversation (#772): checked first by
// whoever will implement it (only when someone asks for it, #931), then
// opened, and from then on each answer that changes the spec is a commit
// on it.

// The first step of a check's answer: what tells it apart from a turn's.
export const CHECK_STEP = 'Buscó decisiones pendientes';

export type TurnOutcome = 'answered' | 'nothing' | 'quota' | 'failed';

// What it needs of the conversation.
export interface PrContext {
  db: Db;
  session: SpecSession;
  ops: SpecOps;
  // What the code integration calls a change (#611).
  change: string;
  quotaWait: () => Promise<string | null>;
  answer(taken: SpecMessage[], prompt: () => Promise<string>, firstSteps: string[]): Promise<{ outcome: TurnOutcome; answer?: ReadAnswer }>;
  notice(text: string): Promise<void>;
}

export class SpecPullRequest {
  // The last check that passed: the spec as it was then, and the pull request's title.
  private reviewed: { tree: string; title: string } | null = null;

  constructor(private readonly c: PrContext) {}

  // The spec read by whoever will implement it, and checked by the agent
  // with what that reader found, when someone asked for the pull request
  // and the spec changed since the last check that passed (#931: only
  // then, so the conversation never waits for it). Whether nothing is left.
  async check(by: string): Promise<{ outcome: TurnOutcome; ready: boolean; title: string }> {
    const { session, ops } = this.c;
    const earlier = await this.earlierChecks();
    let findings = '';
    const turn = await this.c.answer(
      [],
      async () => {
        findings = await ops.review(earlier).catch((error: unknown) => {
          log.error(`spec ${session.issueKey}: la lectura de quien lo implementa falló`, error);
          return '';
        });

        return checkText({ by, findings });
      },
      [CHECK_STEP],
    );
    const ready = turn.outcome === 'answered' && turn.answer?.ready === true;
    this.reviewed = ready ? { tree: await ops.snapshot(), title: turn.answer?.title ?? '' } : null;

    return { outcome: turn.outcome, ready, title: turn.answer?.title ?? '' };
  }

  // What the earlier checks answered, oldest first: the reader doesn't open
  // again what they settled. From the messages, so a new process has them too.
  private async earlierChecks(): Promise<string[]> {
    const { db, session } = this.c;

    return (await listMessages(db, session.id)).filter((m) => m.author === RONIN && m.status === 'done' && m.steps[0] === CHECK_STEP).map((m) => m.text);
  }

  // The pull request someone asked for: the spec checked, then opened if
  // nothing is left to decide; otherwise the conversation asks.
  async open(now: SpecSession): Promise<TurnOutcome> {
    const { db, session, ops } = this.c;
    const waiting = await this.c.quotaWait();
    if (waiting) {
      await this.c.notice(`Sin cuota del agente: el ${this.c.change} se abre ${waiting}.`);
      return 'quota';
    }

    await updateSession(db, session.id, { prState: 'opening' });
    const by = now.prRequestedBy ?? 'Alguien del equipo';
    // Checked already, and nothing changed since: it opens right away.
    // Otherwise it's checked, and opens all the same: what's left to decide
    // goes as open questions, and the conversation goes on until the merge.
    let named = this.reviewed?.title ?? '';
    if (this.reviewed?.tree !== (await ops.snapshot())) {
      const checked = await this.check(by);
      if (checked.outcome !== 'answered') {
        await updateSession(db, session.id, { prState: null, prRequestedBy: null });
        return checked.outcome;
      }
      named = checked.title;
    }

    try {
      const spec = await ops.read('spec.md');
      const title = named || firstHeading(spec) || `Spec de ${session.issueKey}`;
      const sha = await ops.publish(CONVENTIONAL.test(title) ? title : `docs(spec): ${title}`, null);
      const prototype = await ops.lastPrototype().catch((error: unknown) => {
        log.error(`spec ${session.issueKey}: no se pudo leer su último prototipo`, error);
        return null;
      });
      const summary = firstParagraph(sectionOf(spec, /^(el )?problema|^contexto/i)) || `El spec de ${session.issueKey}.`;
      const opened = await ops.openPr({ title, body: prBody({ summary, specDir: session.specDir, spec, prototype, note: PR_NOTE }) });
      await updateSession(db, session.id, { prNumber: opened.number, prState: 'open', ...(sha ? { headSha: sha } : {}) });
      await ops.announce?.({ number: opened.number, url: opened.url, decisions: sectionOf(spec, /^decisiones/i) });
      await this.c.notice(`${by} abrió el ${this.c.change} #${opened.number} (draft). Lo que cambie desde ahora va en un commit nuevo; termina al mergearlo.`);
      log.info(`spec ${session.issueKey}: abrió el ${this.c.change} #${opened.number}`);
    } catch (error) {
      log.error(`spec ${session.issueKey}: no se pudo abrir el ${this.c.change}`, error);
      await updateSession(db, session.id, { prState: null, prRequestedBy: null });
      await this.c.notice(`No se pudo abrir el ${this.c.change}: ${(error as Error).message.split('\n')[0]}. Se puede volver a pedir.`);
      return 'failed';
    }

    return 'answered';
  }

  // An answer that changed the spec, on the pull request.
  async push(now: SpecSession, answer: ReadAnswer): Promise<void> {
    const { db, session, ops } = this.c;
    const what = changedOf(answer);
    try {
      const sha = await ops.publish(`docs(spec): ${what || 'cambios de la conversación'}`, now.headSha);
      if (!sha) return;
      await updateSession(db, session.id, { headSha: sha });
      await this.c.notice(`Commit ${sha.slice(0, 7)} en el ${this.c.change} #${now.prNumber}.`);
    } catch (error) {
      log.error(`spec ${session.issueKey}: no se pudo subir el commit`, error);
      await this.c.notice(
        `No se pudo subir el cambio al ${this.c.change}: ${(error as Error).message.split('\n')[0]}. Queda en el borrador y va con la próxima respuesta.`,
      );
    }
  }
}

// What an answer changed, for its commit's message.
export const changedOf = (answer: ReadAnswer) =>
  answer.changed
    .map((c) => c.section || c.file)
    .slice(0, 3)
    .join(', ');

const firstHeading = (markdown: string) => /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim().slice(0, 120) ?? '';
// A title that already reads as a commit's («docs(spec): …»).
const CONVENTIONAL = /^[a-z]+(\([^)]*\))?!?:\s/;
const firstParagraph = (text: string) => text.split(/\n\s*\n/)[0]?.trim() ?? '';
