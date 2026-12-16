import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GithubSimulator } from './state.js';

// Git over HTTP for the simulated GitHub (#1018): /git/<owner>/<repo>.git/*
// goes to `git http-backend`, a CGI, with the bare repos of SimGit. Without
// authentication: the service only exists in the demo's network and in
// tests. After a push (git-receive-pack), the simulator reads the branches
// again, so the pull requests move to their new head before git hears back.

const PATH = /^\/git\/([^/]+)\/([^/]+?)\.git(\/.*)$/;

export function handleGit(req: IncomingMessage, res: ServerResponse, sim: GithubSimulator): void {
  const url = new URL(req.url ?? '/', 'http://simulador');
  const match = PATH.exec(url.pathname);
  const fullName = match ? `${match[1]}/${match[2]}` : '';

  if (!sim.git || !match || !sim.repos.has(fullName)) {
    req.resume();
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('No existe ese repositorio\n');
    return;
  }

  const isPush = req.method === 'POST' && match[3] === '/git-receive-pack';
  const child = spawn('git', ['http-backend'], { env: cgiEnv(req, url, sim.git.root, `/${fullName}.git${match[3]}`) });
  const stderr: Buffer[] = [];
  let head = Buffer.alloc(0);
  let started = false;
  let answered = false;

  // An answer without the CGI's: once, and only if it hadn't begun.
  const fail = (message: string) => {
    if (answered) return;

    answered = true;
    if (!started) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(`${message}\n`);
    else res.destroy();
  };

  // The client went away (or the simulator stopped) before the answer:
  // http-backend would wait for the rest of the body forever.
  const abandon = () => {
    if (res.writableFinished) return;

    answered = true;
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  };

  req.pipe(child.stdin);
  req.on('close', () => {
    if (!req.complete) abandon();
  });
  res.on('close', abandon);
  child.stdin.on('error', () => undefined);
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));

  // It couldn't start (no git, no file descriptors left).
  child.on('error', (e) => {
    req.unpipe(child.stdin);
    req.resume();
    fail(`No se pudo ejecutar git http-backend: ${e.message}`);
  });

  child.stdout.on('data', (chunk: Buffer) => {
    if (answered) return;

    if (started) {
      res.write(chunk);
      return;
    }

    head = Buffer.concat([head, chunk]);
    const split = headerEnd(head);
    if (!split) return;

    started = true;
    writeCgiHead(res, head.subarray(0, split.at).toString('utf8'));
    res.write(head.subarray(split.at + split.length));
  });

  child.on('close', (code) => {
    if (isPush && code === 0) syncQuietly(sim, fullName);
    if (answered) return;

    if (!started) {
      fail(Buffer.concat(stderr).toString('utf8').trim() || 'git http-backend no contestó');
      return;
    }

    answered = true;
    res.end();
  });
}

function cgiEnv(req: IncomingMessage, url: URL, root: string, pathInfo: string): NodeJS.ProcessEnv {
  const header = (name: string) => {
    const value = req.headers[name];

    return Array.isArray(value) ? value.join(', ') : value;
  };
  const optional: Record<string, string | undefined> = {
    CONTENT_TYPE: header('content-type'),
    CONTENT_LENGTH: header('content-length'),
    HTTP_CONTENT_ENCODING: header('content-encoding'),
    GIT_PROTOCOL: header('git-protocol'),
  };

  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_PROJECT_ROOT: root,
    GIT_HTTP_EXPORT_ALL: '1',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.receivepack',
    GIT_CONFIG_VALUE_0: 'true',
    PATH_INFO: pathInfo,
    REQUEST_METHOD: req.method ?? 'GET',
    QUERY_STRING: url.search.replace(/^\?/, ''),
    REMOTE_USER: 'simulador',
    REMOTE_ADDR: req.socket.remoteAddress ?? '127.0.0.1',
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined)),
  };
}

// Where the CGI headers end: a blank line, with CRLF or LF.
function headerEnd(buf: Buffer): { at: number; length: number } | null {
  const crlf = buf.indexOf('\r\n\r\n');
  const lf = buf.indexOf('\n\n');

  if (crlf >= 0 && (lf < 0 || crlf <= lf)) return { at: crlf, length: 4 };
  if (lf >= 0) return { at: lf, length: 2 };

  return null;
}

// The CGI's headers as the HTTP answer's: Status: gives the status.
function writeCgiHead(res: ServerResponse, block: string): void {
  let status = 200;
  const headers: Record<string, string> = {};

  for (const line of block.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;

    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();

    if (name.toLowerCase() === 'status') status = Number.parseInt(value, 10) || 200;
    else headers[name] = value;
  }

  res.writeHead(status, headers);
}

function syncQuietly(sim: GithubSimulator, fullName: string): void {
  try {
    sim.syncRefs(fullName);
  } catch (e) {
    console.error(`simulador: no se pudieron leer las ramas de ${fullName} después del push: ${(e as Error).message}`);
  }
}
