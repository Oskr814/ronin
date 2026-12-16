import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GithubSimulator, SimUser } from './state.js';

// The seeding API of the simulator as a service (#1018), under /_sim/. It
// exists only when the server starts with admin: true (the CLI does), and has
// no authentication: like /git/, it lives in the demo's network. It answers
// JSON; its messages are for whoever seeds the demo.

// Each part without a leading dot: no ., .. or .git, and nothing that leaves gitRoot.
const NAME = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;
const REPO = /^\/_sim\/repos\/([^/]+\/[^/]+)\/commits$/;
export const PERMISSIONS: SimUser['permission'][] = ['read', 'write'];

class AdminError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function handleAdmin(sim: GithubSimulator, req: IncomingMessage, res: ServerResponse, raw: string): void {
  try {
    const url = new URL(req.url ?? '/', 'http://simulador');
    const body = parse(raw);

    if (req.method !== 'POST') throw new AdminError(404, 'No existe esa ruta');

    if (url.pathname === '/_sim/users') return reply(res, 200, createUser(sim, body));
    if (url.pathname === '/_sim/repos') return reply(res, 200, createRepo(sim, body));

    const commits = REPO.exec(url.pathname);
    if (commits) return reply(res, 200, addCommit(sim, commits[1]!, body));

    throw new AdminError(404, 'No existe esa ruta');
  } catch (error) {
    if (error instanceof AdminError) return reply(res, error.status, { message: error.message });

    reply(res, 500, { message: `simulador: ${error instanceof Error ? error.message : String(error)}` });
  }
}

function createUser(sim: GithubSimulator, body: Record<string, unknown>): { token: string } {
  const login = text(body.login);
  if (!login) throw new AdminError(422, 'Falta el login');
  if (sim.findUser(login)) throw new AdminError(409, `Ya existe el usuario ${login}`);

  const permission = body.permission === undefined ? undefined : PERMISSIONS.find((p) => p === body.permission);
  if (body.permission !== undefined && !permission) throw new AdminError(422, `El permiso tiene que ser uno de: ${PERMISSIONS.join(', ')}`);

  const token = text(body.token);
  const { token: created } = sim.addUser(login, { ...(token ? { token } : {}), ...(permission ? { permission } : {}) });

  return { token: created };
}

function createRepo(sim: GithubSimulator, body: Record<string, unknown>): { sha: string } {
  const fullName = text(body.fullName);
  if (!NAME.test(fullName)) throw new AdminError(422, 'El fullName tiene que ser owner/repo, con letras, números, guiones y puntos, sin empezar con punto');
  if (!sim.git) throw new AdminError(500, 'El simulador no tiene gitRoot');

  // Its bare repo may already be there from an earlier run: a second first commit would stack on it.
  if (sim.repos.has(fullName) || existsSync(sim.git.dirOf(fullName))) throw new AdminError(409, `Ya existe el repositorio ${fullName}`);

  const defaultBranch = text(body.defaultBranch);
  const approvals = body.requiredApprovals ?? 0;
  if (!Number.isInteger(approvals) || (approvals as number) < 0) throw new AdminError(422, 'requiredApprovals tiene que ser un entero desde 0');

  const repo = sim.addRepo(fullName, { ...(defaultBranch ? { defaultBranch } : {}), files: files(body.files) });
  // Its main branch protected as a product repo's: the approvals a merge needs.
  if ((approvals as number) > 0) sim.protect(fullName, repo.defaultBranch, { requiredApprovals: approvals as number });

  return { sha: repo.branches.get(repo.defaultBranch) ?? '' };
}

function addCommit(sim: GithubSimulator, fullName: string, body: Record<string, unknown>): { sha: string } {
  if (!sim.repos.has(fullName) || !sim.git) throw new AdminError(404, `No existe el repositorio ${fullName}`);

  const branch = text(body.branch);
  if (!branch) throw new AdminError(422, 'Falta la rama');

  const sha = sim.git.commit(fullName, branch, files(body.files), text(body.message) || 'Cambio');
  sim.syncRefs(fullName);

  return { sha };
}

function files(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') throw new AdminError(422, 'Faltan los archivos');

  const out: Record<string, string> = {};
  for (const [path, content] of Object.entries(value)) {
    if (typeof content !== 'string') throw new AdminError(422, `El contenido de ${path} tiene que ser texto`);
    out[path] = content;
  }

  return out;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parse(raw: string): Record<string, unknown> {
  if (!raw) return {};

  try {
    const parsed: unknown = JSON.parse(raw);

    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new AdminError(400, 'El cuerpo no es JSON');
  }
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
}
