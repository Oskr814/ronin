import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GithubSimulator } from './state.js';

// The web pages of the simulated GitHub (#1018): what a link of ronin's
// opens in a browser, as a minimal HTML page. Without authentication. All
// text that comes from the simulator's data is escaped.

const PATH = /^\/([^/]+)\/([^/]+)(?:\/(issues|pull|commit|blob)\/(.+))?\/?$/;
// The first segments that belong to the REST API, git or the seeding API.
const RESERVED = new Set(['repos', 'user', 'users', 'search', 'rate_limit', 'graphql', 'app', 'git', '_sim']);

// Whether the request is for a web page; if so, answers it.
export function handleWeb(sim: GithubSimulator, req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  const url = new URL(req.url ?? '/', 'http://simulador');
  const match = PATH.exec(decoded(url.pathname));
  if (!match || RESERVED.has(match[1]!)) return false;

  const fullName = `${match[1]}/${match[2]}`;
  const kind = match[3];
  const rest = (match[4] ?? '').replace(/\/$/, '');
  const repo = sim.repos.get(fullName);

  const page = repo ? render(sim, fullName, kind, rest) : null;
  if (!page) {
    send(res, 404, layout('No existe', '<p>No existe esta página.</p>'));
    return true;
  }

  send(res, 200, page);

  return true;
}

function render(sim: GithubSimulator, fullName: string, kind: string | undefined, rest: string): string | null {
  if (!kind) return repoPage(sim, fullName);
  if (kind === 'issues' || kind === 'pull') return itemPage(sim, fullName, kind, Number(rest));
  if (kind === 'commit') return commitPage(sim, fullName, rest);

  return blobPage(sim, fullName, rest);
}

function repoPage(sim: GithubSimulator, fullName: string): string {
  const repo = sim.repo(fullName);
  const entry = sim.git?.entryAt(fullName, repo.defaultBranch, '');
  const files = entry?.type === 'dir' ? entry.entries : [];
  const readme = sim.git?.entryAt(fullName, repo.defaultBranch, 'README.md');

  const list = files
    .map(
      (f) =>
        `<li>${f.type === 'dir' ? '' : `<a href="/${esc(fullName)}/blob/${esc(repo.defaultBranch)}/${esc(f.path)}">`}${esc(f.name)}${f.type === 'dir' ? '/' : '</a>'}</li>`,
    )
    .join('');

  return layout(
    fullName,
    `<p>Rama principal: <code>${esc(repo.defaultBranch)}</code></p><ul>${list}</ul>${readme?.type === 'file' ? `<pre>${esc(readme.content.toString('utf8'))}</pre>` : ''}`,
  );
}

function itemPage(sim: GithubSimulator, fullName: string, kind: 'issues' | 'pull', number: number): string | null {
  const item = sim.repo(fullName).items.get(number);
  if (!item || Boolean(item.pull) !== (kind === 'pull')) return null;

  const state = item.pull?.merged ? 'merged' : item.state;
  const comments = item.comments.map((c) => `<div class="c"><strong>${esc(c.user.login)}</strong><pre>${esc(c.body)}</pre></div>`).join('');
  const branches = item.pull ? `<p><code>${esc(item.pull.head)}</code> hacia <code>${esc(item.pull.base)}</code></p>` : '';

  return layout(
    `${item.title} #${item.number}`,
    `<p><span class="s">${esc(state)}</span> por ${esc(item.user.login)}</p>${branches}<pre>${esc(item.body)}</pre>${comments}`,
  );
}

function commitPage(sim: GithubSimulator, fullName: string, sha: string): string | null {
  const commit = sim.git?.commitOf(fullName, sha);
  if (!commit) return null;

  const files = sim.git!.diff(fullName, commit.parents[0] ?? null, commit.sha);
  const diff = files.map((f) => `<h3>${esc(f.path)}</h3><pre>${esc(f.patch ?? '')}</pre>`).join('');

  return layout(`Commit ${commit.sha.slice(0, 7)}`, `<pre>${esc(commit.message)}</pre><p>${esc(commit.author.name)}</p>${diff}`);
}

// The ref may have slashes (feature/a), so try the shortest first.
function blobPage(sim: GithubSimulator, fullName: string, rest: string): string | null {
  const parts = rest.split('/');

  for (let i = 1; i < parts.length; i += 1) {
    const entry = sim.git?.entryAt(fullName, parts.slice(0, i).join('/'), parts.slice(i).join('/'));
    if (entry?.type === 'file') return layout(entry.path, `<pre>${esc(entry.content.toString('utf8'))}</pre>`);
  }

  return null;
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem}pre{background:#f6f8fa;padding:.75rem;overflow:auto;white-space:pre-wrap}.s{border:1px solid #888;border-radius:1em;padding:0 .6em}.n{background:#fff8c5;padding:.4rem .75rem;border-radius:6px}.c{border-top:1px solid #ddd;margin-top:1rem}</style>
</head><body><p class="n">GitHub simulado de la demo de ronin</p><h1>${esc(title)}</h1>${body}</body></html>`;
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function send(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(html);
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
