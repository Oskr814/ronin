import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { install } from './install.js';
import type { Place } from './pins.js';
import { programStatus } from './state.js';

// The installer of an agent's program (#1381), against a server that stands
// for npm: a package with a script that says its version.

let root: string;
let server: Server;
let answer: (req: IncomingMessage, res: ServerResponse) => void;
let requests: Array<string | undefined>;

function packed(version: string, script = `#!/bin/sh\necho "${version} (Claude Code)"\n`): Buffer {
  const dir = mkdtempSync(join(root, 'npm-'));
  mkdirSync(join(dir, 'package'));
  writeFileSync(join(dir, 'package', 'claude'), script, { mode: 0o700 });
  // Something to send in more than one piece.
  writeFileSync(join(dir, 'package', 'README.md'), createHash('sha512').update(version).digest('hex').repeat(4000));
  execFileSync('tar', ['-czf', join(dir, 'p.tgz'), '-C', dir, 'package']);

  return readFileSync(join(dir, 'p.tgz'));
}

function placeFor(archive: Buffer, version = '1.0.0'): Place {
  const { port } = server.address() as AddressInfo;

  return {
    dir: join(root, 'agents', 'claude'),
    bundled: join(root, 'bundled', 'claude'),
    pin: {
      name: 'Claude Code',
      package: '@example/claude',
      version,
      build: {
        url: `http://127.0.0.1:${port}/p.tgz`,
        integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
        bytes: archive.length,
        unpackedBytes: 1000,
        bin: 'claude',
      },
    },
  };
}

const serving = (archive: Buffer) => (answer = (_req, res) => void res.end(archive));

const left = (place: Place) => readdirSync(place.dir).sort();

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ronin-program-'));
  requests = [];
  server = createServer((req, res) => {
    requests.push(req.headers.range);
    answer(req, res);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

describe('installing a program', () => {
  it('leaves it in the folder of its version, for everybody to run and nobody to change, and nothing else', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    serving(archive);

    const end = await install(place);

    expect(end).toBe('installed');
    expect(left(place)).toEqual(['1.0.0']);
    expect(statSync(join(place.dir, '1.0.0', 'claude')).mode & 0o777).toBe(0o755);
    expect(await programStatus('claude', place)).toMatchObject({ step: 'installed', version: '1.0.0', why: null });
  });

  it('goes on from where it was when the connection drops', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    const half = Math.floor(archive.length / 2);
    answer = (req, res) => {
      if (!req.headers.range) {
        res.writeHead(200, { 'content-length': archive.length });
        res.write(archive.subarray(0, half), () => setTimeout(() => res.destroy(), 20));
        return;
      }
      const from = Number(/bytes=(\d+)-/.exec(req.headers.range)![1]);
      res.writeHead(206).end(archive.subarray(from));
    };

    const end = await install(place, { waitMs: 1 });

    expect(end).toBe('installed');
    expect(requests).toEqual([undefined, `bytes=${half}-`]);
  });

  it('starts again when the server sends the whole instead of the rest', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    let first = true;
    answer = (_req, res) => {
      if (!first) return void res.end(archive);
      first = false;
      res.writeHead(200, { 'content-length': archive.length });
      res.write(archive.subarray(0, 100), () => setTimeout(() => res.destroy(), 20));
    };

    expect(await install(place, { waitMs: 1 })).toBe('installed');
  });

  it('throws away a file that is not the expected one', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    const other = Buffer.from(archive);
    other[archive.length - 1] ^= 1;
    serving(other);

    const end = await install(place);

    expect(end).toBe('failed');
    expect(left(place)).toEqual(['state.json']);
    expect(await programStatus('claude', place)).toMatchObject({
      step: 'failed',
      why: 'El archivo descargado no es el esperado y se descartó.',
      retryAt: null,
    });
  });

  it('says there is no connection, and when it tries again if it is its own', async () => {
    const place = placeFor(packed('1.0.0'));
    answer = (_req, res) => void res.destroy();

    const end = await install(place, { auto: true, tries: 2, waitMs: 1 });

    const status = await programStatus('claude', place);
    expect(end).toBe('failed');
    expect(status.why).toMatch(/^No hay conexión con 127\.0\.0\.1:\d+\.$/);
    expect(Date.parse(status.retryAt!)).toBeGreaterThan(Date.now() + 4 * 60_000);
  });

  it('opens the connection again when no data comes', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    let first = true;
    answer = (_req, res) => {
      if (!first) return void res.end(archive);
      first = false;
      res.writeHead(200).write('x');
    };
    // The first piece isn't the file's: the whole comes again after.
    const end = await install(place, { quietMs: 80, waitMs: 1 });

    expect(end).toBe('installed');
    expect(requests).toHaveLength(2);
  });

  it('does not keep one that does not run here', async () => {
    const archive = packed('1.0.0', '#!/bin/sh\nexit 1\n');
    const place = placeFor(archive);
    serving(archive);

    expect(await install(place)).toBe('failed');
    expect(left(place)).toEqual(['state.json']);
  });

  it('says how much disk it needs when there is not enough', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    place.pin.build.unpackedBytes = 1e18;
    serving(archive);

    await install(place);

    expect((await programStatus('claude', place)).why).toMatch(/^No queda espacio en el disco: hacen falta \d+ MB libres\.$/);
    expect(requests).toEqual([]);
  });

  it('leaves nothing behind when it is cancelled', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    const stop = new AbortController();
    answer = (_req, res) => void res.writeHead(200).write(archive.subarray(0, 10));

    const end = await install(place, { signal: stop.signal, onData: () => stop.abort() });

    expect(end).toBe('cancelled');
    expect(left(place)).toEqual([]);
    expect((await programStatus('claude', place)).step).toBe('missing');
  });

  it('is one at a time, and one that died does not stop the next', async () => {
    const archive = packed('1.0.0');
    const place = placeFor(archive);
    serving(archive);
    mkdirSync(place.dir, { recursive: true });
    const lock = join(place.dir, 'lock');
    writeFileSync(lock, '');

    const meanwhile = await install(place);
    utimesSync(lock, new Date(0), new Date(0));
    const after = await install(place);

    expect([meanwhile, after]).toEqual(['busy', 'installed']);
    expect(existsSync(lock)).toBe(false);
  });

  it('keeps the version before and takes out the older ones', async () => {
    for (const version of ['1.0.0', '1.0.1', '1.0.2']) {
      const archive = packed(version);
      serving(archive);
      await install(placeFor(archive, version));
    }

    expect(left(placeFor(Buffer.from('')))).toEqual(['1.0.1', '1.0.2']);
  });

  it('downloads nothing when the image brings it', async () => {
    const place = placeFor(packed('1.0.0'));
    mkdirSync(join(place.bundled, '1.0.0'), { recursive: true });
    writeFileSync(join(place.bundled, '1.0.0', 'claude'), '');

    expect(await install(place)).toBe('installed');
    expect(requests).toEqual([]);
  });
});
