import { log } from '@platform/logger.js';
import { drain } from './drain.js';

// Stopping a process that runs the job queue (SIGTERM, what `docker compose`
// sends to stop or recreate it; SIGINT, Ctrl-C) is a drain (#325): `stop`
// stops taking jobs, and the process goes once every process it started has
// ended. The queue keeps what arrives meanwhile for whoever runs it next.
// The runner of a team's installation (jobs/main.ts) and, in personal mode
// (#503), the server, which runs the queue itself: without it, the server
// was the container's PID 1 with no handler, SIGTERM did nothing, and Docker
// killed it, agents and all, at the end of its stop_grace_period.
export interface StopDeps {
  // What's left running, waited for (drain.ts); and how it goes.
  wait?: (report: (busy: string[]) => void) => Promise<void>;
  exit?: (code: number) => void;
  // Where the signals come from; the process's, except in a test.
  on?: (signal: NodeJS.Signals, handler: (signal: NodeJS.Signals) => void) => void;
}

export function drainOnSignals(who: string, stop: () => void | Promise<void>, deps: StopDeps = {}): (signal: NodeJS.Signals) => Promise<void> {
  const { wait = drain, exit = (code) => process.exit(code), on = (signal, handler) => void process.on(signal, handler) } = deps;
  let stopping = false;
  const onSignal = async (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    log.info(`${who}: ${signal}, no toma más trabajos y espera a los que están corriendo`);
    await stop();
    await wait((busy) => log.info(`${who}: esperando a ${busy.length} proceso(s) antes de salir: ${busy.join('; ')}`));
    log.info(`${who}: no queda nada corriendo, sale`);
    exit(0);
  };
  on('SIGTERM', (signal) => void onSignal(signal));
  on('SIGINT', (signal) => void onSignal(signal));
  return onSignal;
}
