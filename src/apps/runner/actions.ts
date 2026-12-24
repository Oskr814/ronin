import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ACTIONS, ActionRefused } from '@platform/actions/catalog.js';
import { ACTION_FAILED, startLoopback, type ActionAnswer, type Loopback } from '@platform/actions/loopback.js';
import type { RunServices } from '@platform/actions/executors.js';
import type { AgentUser } from '@platform/agents/own-user.js';
import { log } from '@platform/logger.js';
import type { CallAnswer, RemoteCall, RemoteRun } from '@platform/runners/protocol.js';
import { packTree } from '@platform/runners/tree.js';

// ronin-act on this machine (#1340): the services its tests need come up
// here, next to the code; the rest is asked of the central node, with the
// state of the checkout, and it decides.

// To the central node and back; throws once it no longer has the run.
export type Ask = (call: RemoteCall) => Promise<CallAnswer>;

const LOCAL = ['services.up', 'services.run'] as const;
type Local = (typeof LOCAL)[number];
const isLocal = (name: string): name is Local => (LOCAL as readonly string[]).includes(name);

export function startActions(run: RemoteRun, repo: string, user: AgentUser | null, services: RunServices, ask: Ask): Promise<Loopback> {
  const actions = run.work!.actions;
  const forward = async (name: string, input: unknown): Promise<ActionAnswer> =>
    ask({ id: randomUUID(), name, input, tree: await packTree(repo, run.sha, user) });
  const here = async (name: Local, input: unknown): Promise<ActionAnswer> => {
    const parsed = ACTIONS[name].input.safeParse(input);
    if (!parsed.success) throw new ActionRefused(parsed.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; '));
    if ('services' in parsed.data) return { status: 200, payload: { ok: true, ports: await services.up(parsed.data.services) } };

    return { status: 200, payload: { ok: true, ...(await services.run(parsed.data.service, parsed.data.command)) } };
  };

  return startLoopback({
    label: run.label,
    list: () => actions,
    call: async (name, input) => {
      try {
        return isLocal(name) && actions.some((a) => a.name === name) ? await here(name, input) : await forward(name, input);
      } catch (error) {
        if (error instanceof ActionRefused) return { status: 400, payload: { error: error.message } };

        log.error(`[${run.label}] la acción ${name} falló`, error);
        return { status: 500, payload: { error: ACTION_FAILED } };
      }
    },
  });
}

// Sent until the central node has it, with the same id each time, and then
// asked for its answer.
export async function askUntil(
  send: () => Promise<unknown>,
  look: () => Promise<CallAnswer | null>,
  { gone, giveUpMs, everyMs }: { gone: (error: unknown) => boolean; giveUpMs: number; everyMs: number },
): Promise<CallAnswer> {
  let sent = false;
  let heard = Date.now();
  for (;;) {
    try {
      if (!sent) await send();
      sent = true;
      const answer = await look();
      heard = Date.now();
      if (answer) return answer;
    } catch (error) {
      if (gone(error) || Date.now() - heard > giveUpMs) throw error;
    }
    await sleep(everyMs);
  }
}
