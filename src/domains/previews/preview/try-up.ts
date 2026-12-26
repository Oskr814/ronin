import { ActionRefused } from '@platform/actions/catalog.js';
import type { ActionResult } from '@platform/actions/executors.js';

// The agent that writes a manifest tries it while it works (#1442, the
// app.up action): it has no Docker, so ronin brings the app up with what it
// left in its output dir and tells it how that went.

// Under the two minutes the agent's shell gives a command: a try that takes
// longer goes on, and the next call waits for the same one.
const WAIT_MS = 100_000;
// Between one cut and the next, while a try goes on to its next step.
const CUT_AGAIN_MS = 5_000;
// No try starts after this long, so the run (30 minutes) has time left to
// leave its manifest.
export const TRY_WINDOW_MS = 20 * 60_000;
export const MAX_TRIES = 8;

// How a manifest did: it failed on a step, or came up, with what its check
// found (null: it works).
export type TriedManifest = { failed: string; logs: string } | { problem: string | null };
export type TryManifest = (text: string) => Promise<TriedManifest>;

interface TriesOptions {
  // The manifest as the agent has it now.
  read: () => Promise<string | null>;
  // Throws with what's wrong with it, before anything of it runs.
  validate: (text: string) => void;
  tryUp: TryManifest;
  // Ends the try that is on.
  cut: () => Promise<void>;
  waitMs?: number;
  now?: () => number;
}

export interface ManifestTries {
  up: () => Promise<ActionResult>;
  // The run ended: a try still on is cut, and waited for.
  close: () => Promise<void>;
}

// tone: keep, answers to the agent.
const told = (tried: TriedManifest): ActionResult => {
  if ('failed' in tried) return { status: 'failed', error: tried.failed, logs: tried.logs };

  return tried.problem === null ? { status: 'up' } : { status: 'up-with-problems', problems: tried.problem };
};

// What `result` gives, or null if it takes longer.
async function within<T>(result: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const later = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));

  return Promise.race([result, later]).finally(() => clearTimeout(timer));
}

export function manifestTries({ read, validate, tryUp, cut, waitMs = WAIT_MS, now = Date.now }: TriesOptions): ManifestTries {
  const began = now();
  let count = 0;
  let closed = false;
  let going: { result: Promise<ActionResult>; over: boolean } | null = null;
  // Two calls at once are the same try.
  let starting: Promise<void> | null = null;

  const start = async () => {
    if (count >= MAX_TRIES || now() - began > TRY_WINDOW_MS)
      // tone: keep, an answer to the agent.
      throw new ActionRefused('ya no quedan pruebas en esta corrida: deja tu mejor manifiesto, con su motivo, y termina');

    const text = await read();
    if (text === null) throw new ActionRefused('no hay un ronin.app.json en tu carpeta de salida');
    try {
      validate(text);
    } catch (error) {
      throw new ActionRefused(`el manifiesto no es válido: ${(error as Error).message}`);
    }
    if (closed) throw new ActionRefused('la corrida ya terminó');

    count++;
    // What isn't a step's failure (no app by that name) is the agent's to know too.
    const mine = {
      over: false,
      result: tryUp(text)
        .then(told, (error: unknown): ActionResult => ({ status: 'failed', error: (error as Error).message, logs: '' }))
        .finally(() => (mine.over = true)),
    };
    going = mine;
  };

  return {
    async up() {
      if (!going) await (starting ??= start().finally(() => (starting = null)));

      const mine = going!;
      const result = await within(mine.result, waitMs);
      if (!result) return { status: 'running' };

      if (going === mine) going = null;

      return result;
    },
    async close() {
      closed = true;
      await starting?.catch(() => {});
      while (going && !going.over) {
        await cut();
        await within(going.result, CUT_AGAIN_MS);
      }
      going = null;
    },
  };
}
