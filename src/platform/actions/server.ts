import { log } from '../logger.js';
import {
  ActionNotAllowed,
  ActionRefused,
  describeActions,
  validateAction,
  type ActionInput,
  type CheckoutState,
  type RunScope,
  type ValidAction,
} from './catalog.js';
import type { ActionResult } from './executors.js';
import { ACTION_FAILED, startLoopback, type ActionAnswer, type ActionListing, type Loopback, type LoopbackOptions } from './loopback.js';

// The supervisor's side of the actions (#257): a small HTTP server on
// loopback, one per run, that holds whatever the actions need (the GitHub
// write token) while the agent only gets its URL and a credential good for
// this run and this scope. The agent's client (bin/ronin-act) carries no
// secret of its own. The credential alone is not enough: once the run's
// `claude` is up (bind), only its own processes are answered (peer.ts).

export interface ActionCall {
  at: string;
  name: string;
  outcome: 'ok' | 'refused' | 'error';
  error?: string;
}

export interface ActionsServer extends Loopback {
  // What the run may ask for, as its CLI lists it.
  actions: () => ActionListing[];
  // Every call, refused ones included, for the run's log.
  calls: ActionCall[];
  // What result.report said, when the agent got to it.
  report: () => ActionInput<'result.report'> | null;
}

export interface ActionsServerOptions {
  scope: RunScope;
  checkout: () => Promise<CheckoutState>;
  execute: (action: ValidAction) => Promise<ActionResult>;
  label: string;
  // An action asked for that doesn't exist or isn't the run's, by its name (#1143).
  onNotAllowed?: (name: string) => Promise<void>;
  fromRun?: LoopbackOptions['fromRun'];
}

export async function startActionsServer(opts: ActionsServerOptions): Promise<ActionsServer> {
  const actions = () => describeActions(opts.scope);
  const calls: ActionCall[] = [];
  let report: ActionInput<'result.report'> | null = null;

  const handle = async (name: string, raw: unknown): Promise<ActionAnswer> => {
    const call: ActionCall = { at: new Date().toISOString(), name, outcome: 'ok' };
    calls.push(call);
    try {
      const action = await validateAction(opts.scope, name, raw, opts.checkout);
      const result = await opts.execute(action);
      if (action.name === 'result.report') report = action.input;
      log.info(`[${opts.label}] acción ${name}: ok`);
      return { status: 200, payload: { ok: true, ...result } };
    } catch (error) {
      const refused = error instanceof ActionRefused;
      call.outcome = refused ? 'refused' : 'error';
      call.error = (error as Error).message;
      if (error instanceof ActionNotAllowed) await opts.onNotAllowed?.(name);
      if (refused) log.info(`[${opts.label}] acción ${name} rechazada: ${call.error}`);
      else log.error(`[${opts.label}] acción ${name} falló`, error);
      return refused ? { status: 400, payload: { error: call.error } } : { status: 500, payload: { error: ACTION_FAILED } };
    }
  };

  const server = await startLoopback({
    label: opts.label,
    list: actions,
    call: handle,
    ...(opts.fromRun ? { fromRun: opts.fromRun } : {}),
  });

  return { ...server, actions, calls, report: () => report };
}
