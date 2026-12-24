import { createHash, type Hash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Build } from './pins.js';

// A program's package, downloaded and checked against its hash. A
// connection that drops goes on from where it was.

export class WrongHash extends Error {}
export class NoNetwork extends Error {}

export interface DownloadOptions {
  signal: AbortSignal;
  onData: (got: number) => void;
  // Without data for this long, the connection is opened again.
  quietMs?: number;
  // How many times in a row it may fail without bringing anything.
  tries?: number;
  waitMs?: number;
}

export async function download(build: Build, file: string, opts: DownloadOptions): Promise<void> {
  const { signal, onData, quietMs = 60_000, tries = 5, waitMs = 2_000 } = opts;
  const out = await open(file, 'w', 0o600);
  let hash: Hash = createHash('sha512');
  let got = 0;
  let failed = 0;

  try {
    while (got < build.bytes) {
      signal.throwIfAborted();
      const before = got;
      const cut = new AbortController();
      let quiet = setTimeout(() => cut.abort(), quietMs);

      try {
        const answer = await fetch(build.url, {
          signal: AbortSignal.any([signal, cut.signal]),
          // As it is: a proxy that compressed it again would change its size.
          headers: { 'accept-encoding': 'identity', ...(got ? { range: `bytes=${got}-` } : {}) },
        });
        if (!answer.ok || !answer.body) throw new Error(`respondió ${answer.status}`);
        // It sends the whole again instead of the rest.
        if (got && answer.status !== 206) {
          await out.truncate(0);
          hash = createHash('sha512');
          got = 0;
        }

        for await (const chunk of Readable.fromWeb(answer.body as ReadableStream<Uint8Array>) as AsyncIterable<Uint8Array>) {
          clearTimeout(quiet);
          quiet = setTimeout(() => cut.abort(), quietMs);
          if (got + chunk.length > build.bytes) throw new WrongHash('es más grande que el esperado');
          await out.write(chunk, 0, chunk.length, got);
          hash.update(chunk);
          got += chunk.length;
          onData(got);
        }
        if (got < build.bytes) throw new Error('la conexión se cortó');
      } catch (error) {
        // A full disk isn't the network's fault.
        if (signal.aborted || error instanceof WrongHash || (error as NodeJS.ErrnoException).code === 'ENOSPC') throw error;

        failed = got > before ? 1 : failed + 1;
        if (failed >= tries) throw new NoNetwork(`no se pudo descargar de ${new URL(build.url).host}`, { cause: error });
        await sleep(waitMs * failed, undefined, { signal });
      } finally {
        clearTimeout(quiet);
      }
    }
  } finally {
    await out.close();
  }

  if (`sha512-${hash.digest('base64')}` !== build.integrity) throw new WrongHash('no es el esperado');
}
