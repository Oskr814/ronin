import { joinCommand, pauseCommand, runCommand, statusCommand } from './commands.js';

// A machine that runs a workspace's work (#1340): `ronin-entrypoint
// remote-runner <command>`, through scripts/runner.sh. It doesn't load
// ronin's config: here there's no .env and no database.

const USAGE = 'Uso: scripts/runner.sh join <url> <código> | pause | resume | status | start | stop';

const dir = process.env.RONIN_RUNNER_DIR || '/data';
const [command, ...args] = process.argv.slice(2);

async function main(): Promise<string | void> {
  if (command === 'join' && args.length === 2) return joinCommand(dir, args[0], args[1]);
  if (command === 'pause' || command === 'resume') return pauseCommand(dir, command === 'pause');
  if (command === 'status') return statusCommand(dir);
  if (command === 'run') {
    const stop = new AbortController();
    for (const name of ['SIGTERM', 'SIGINT'] as const) process.once(name, () => stop.abort());

    return runCommand(dir, stop.signal);
  }
  throw new Error(USAGE);
}

try {
  const said = await main();
  if (said) console.log(said);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
