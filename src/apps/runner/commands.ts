import { keepPrograms, missingProgram } from '@platform/agents/program/programs.js';
import { log } from '@platform/logger.js';
import { BEAT_MS, type RunnerOrders } from '@platform/runners/protocol.js';
import { beat, CentralError, join, pause } from './central.js';
import { centralUrl, readCredential, saveCredential, type Credential } from './credential.js';
import { machineState } from './machine.js';
import { runnerHome } from './run.js';
import { wait } from './wait.js';
import { workLoop } from './work.js';

// What `scripts/runner.sh` runs on the machine (#1340).

const NOT_JOINED = 'Esta máquina no está conectada: el comando para conectarla se crea en Ajustes → Workspaces → Runners.';

function sayPause(paused: RunnerOrders['paused']): string {
  if (!paused.length) return 'en marcha';

  return `en pausa desde ${paused.map((by) => (by === 'machine' ? 'esta máquina' : 'el tablero')).join(' y ')}`;
}

export async function joinCommand(dir: string, address: string, code: string): Promise<string> {
  const url = centralUrl(address);
  // Before the code is spent: one that can't be kept would leave the machine out.
  await checkWritable(dir);
  const { secret, name, workspace } = await join(url, code, await machineState(dir));
  await saveCredential(dir, { url, secret });

  return `Listo: esta máquina es el runner ${name} de ${workspace}.`;
}

// Writes what there is again, or an empty one: whether the volume takes it.
async function checkWritable(dir: string): Promise<void> {
  await saveCredential(dir, (await readCredential(dir)) ?? { url: '', secret: '' });
}

async function credentialOf(dir: string) {
  const credential = await readCredential(dir);
  if (!credential?.secret) throw new Error(NOT_JOINED);

  return credential;
}

export async function pauseCommand(dir: string, paused: boolean): Promise<string> {
  const orders = await pause(await credentialOf(dir), paused);

  return `${orders.name}: ${sayPause(orders.paused)}.`;
}

export async function statusCommand(dir: string): Promise<string> {
  const orders = await beat(await credentialOf(dir), await machineState(dir));

  return `${orders.name}, runner de ${orders.workspace}: conectado, ${sayPause(orders.paused)}. Turnos: ${orders.slots}.`;
}

// The loop of the service. It reads the credential on every beat, so a join
// while it runs takes effect without a restart, and says only what changes.
export async function runCommand(dir: string, signal: AbortSignal, { every = BEAT_MS, claimMs, eventsMs }: Pace = {}): Promise<void> {
  let said = '';
  const say = (text: string, bad = false) => {
    if (text === said) return;

    said = text;
    if (bad) log.error(text);
    else log.info(text);
  };

  let here: { credential: Credential; orders: RunnerOrders } | null = null;
  // Its agent's program (#1381), once it's connected; until it's there, it takes no run.
  let joined = false;
  const programs = keepPrograms(async () => (joined ? ['claude'] : []));
  const now = () => (missingProgram('claude') ? null : here);
  const working = workLoop({ home: runnerHome(dir), now, claimMs, eventsMs }, signal);
  while (!signal.aborted) {
    try {
      const credential = await readCredential(dir);
      if (!credential?.secret) {
        here = null;
        say(NOT_JOINED);
      } else {
        const orders = await beat(credential, await machineState(dir));
        here = { credential, orders };
        if (!joined || orders.install) {
          joined = true;
          void programs.check(orders.install);
        }
        say(`${orders.name}, runner de ${orders.workspace}: conectado, ${sayPause(orders.paused)}.`);
      }
    } catch (error) {
      here = null;
      say(error instanceof CentralError ? error.message : `No se pudo llegar al nodo central: ${(error as Error).message}. Se vuelve a intentar.`, true);
    }
    // More often while it installs, for the dashboard to show how it goes.
    await wait(here && missingProgram('claude') ? Math.min(every, INSTALLING_MS) : every, signal);
  }
  programs.stop();
  await working;
}

const INSTALLING_MS = 2_000;

interface Pace {
  every?: number;
  claimMs?: number;
  eventsMs?: number;
}
