import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { install } from '@platform/agents/program/install.js';
import { placeOf } from '@platform/agents/program/pins.js';
import { programStatus } from '@platform/agents/program/state.js';

// Installs an agent's program from a terminal (#1381): the image's `claude`
// when it isn't there (docker/agent-program.sh), and the build of an image
// that brings it (Dockerfile's AGENTS). Without ronin's config or its database.
//
//   node dist/apps/cli/agent-program.js claude [--ask "para sacar el token"]

const { positionals, values } = parseArgs({ allowPositionals: true, options: { ask: { type: 'string' } } });
const [kind = ''] = positionals;
const place = placeOf(kind);
const mb = (bytes: number) => Math.round(bytes / 1e6);

async function accepted(name: string, bytes: number, why: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await terminal.question(`Hace falta instalar ${name}${why ? ` ${why}` : ''} (${mb(bytes)} MB, de npm).\n¿Instalarlo ahora? [S/n] `);
  terminal.close();

  return /^(s|si|sí|y|yes)?$/i.test(answer.trim());
}

function draw(name: string, got: number, bytes: number): void {
  if (!process.stderr.isTTY) return;

  const full = Math.round((got / bytes) * 20);
  const how = got < bytes ? `${'█'.repeat(full)}${'░'.repeat(20 - full)} ${mb(got)} de ${mb(bytes)} MB` : 'comprobando';
  process.stderr.write(`\r\x1b[KInstalando ${name}… ${how}`);
}

async function main(): Promise<void> {
  if (!place) throw new Error(`ronin no instala «${kind}» en esta máquina.`);

  const { name, build } = place.pin;
  if (values.ask !== undefined && !(await accepted(name, build.bytes, values.ask))) throw new Error(`${name} no se instaló.`);

  let drawn = 0;
  const onData = (got: number) => {
    if (got < build.bytes && Date.now() - drawn < 100) return;
    drawn = Date.now();
    draw(name, got, build.bytes);
  };
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());

  // Another process may be on it already: ronin's, from the dashboard.
  let end = await install(place, { onData, signal: stop.signal, quiet: true });
  while (end === 'busy' && !stop.signal.aborted) {
    draw(name, (await programStatus(kind, place)).got, build.bytes);
    await sleep(500);
    end = await install(place, { onData, signal: stop.signal, quiet: true });
  }
  if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
  if (end === 'installed') return console.error(`${name} quedó instalado.\n`);

  throw new Error(
    end === 'failed'
      ? `No se pudo instalar ${name}. ${(await programStatus(kind, place)).why ?? ''}\nPara volver a intentar, corre otra vez el comando.`
      : `${name} no se instaló.`,
  );
}

try {
  await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
