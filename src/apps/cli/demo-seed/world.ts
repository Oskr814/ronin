import { readFileSync } from 'node:fs';

// The demo's world (#1018): what demo/seed.json says GitHub has, put in the
// simulator before ronin starts. The users and the repo through its seeding
// API (/_sim/), the issues and the pull request through its REST, each as
// the person who writes it, as on GitHub.

export interface DemoSeed {
  // requiredApprovals: its main branch's protection, as a product repo's.
  repo: { fullName: string; files: Record<string, string>; requiredApprovals?: number };
  people: Array<{ login: string; token: string }>;
  issues: Array<{ title: string; body: string; state?: 'open' | 'closed'; by: string; then?: 'delegate' | 'comment' | 'spec' }>;
  pulls: Array<{
    title: string;
    by: string;
    branch: string;
    files: Record<string, string>;
    threads?: Array<{ path: string; line: number; body: string; by: string }>;
  }>;
  // What the demo leaves out, and why.
  notes?: string[];
}

// ronin's own account in the simulator: its token is RONIN_DEMO_TOKEN.
export const DEMO_LOGIN = 'ronin-demo';

// Four levels below the root, in src/ and in dist/ alike.
const SEED = new URL('../../../../demo/seed.json', import.meta.url);

export function loadSeed(): DemoSeed {
  return JSON.parse(readFileSync(SEED, 'utf8')) as DemoSeed;
}

export class SeedError extends Error {}

// A call to the simulator; its answer, or a SeedError that says what failed.
async function call<T>(
  simUrl: string,
  what: string,
  path: string,
  body: unknown,
  opts: { token?: string; method?: string; conflictOk?: boolean } = {},
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${simUrl}${path}`, {
    method: opts.method ?? 'POST',
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };

  if (!res.ok && !(opts.conflictOk && res.status === 409))
    throw new SeedError(`No se pudo ${what}: el simulador respondió ${res.status} (${data.message ?? 'sin mensaje'}).`);

  return { status: res.status, data };
}

function tokenOf(seed: DemoSeed, login: string): string {
  const person = seed.people.find((p) => p.login === login);
  if (!person) throw new SeedError(`${login} no está entre las personas de demo/seed.json.`);

  return person.token;
}

// Everything in the simulator, in order: its users, the repo with its
// files, the issues (closed when the seed says so) and each pull request
// with its review threads. A repo already there with all of that is a world
// already seeded: nothing more is done. One with only part of it (a run that
// stopped halfway) is an error: it's seeded again from scratch.
export async function seedWorld(
  simUrl: string,
  seed: DemoSeed,
  demoToken = process.env.RONIN_DEMO_TOKEN ?? '',
  log: (line: string) => void = () => {},
): Promise<void> {
  if (!demoToken.trim()) throw new SeedError('Falta RONIN_DEMO_TOKEN: es el token de ronin-demo en el simulador.');

  for (const user of [{ login: DEMO_LOGIN, token: demoToken }, ...seed.people]) {
    const { status } = await call(simUrl, `crear el usuario ${user.login}`, '/_sim/users', { ...user, permission: 'write' }, { conflictOk: true });
    log(status === 409 ? `El usuario ${user.login} ya estaba.` : `Usuario ${user.login} creado.`);
  }

  const repo = seed.repo.fullName;
  const created = await call(
    simUrl,
    `crear el repositorio ${repo}`,
    '/_sim/repos',
    { fullName: repo, files: seed.repo.files, requiredApprovals: seed.repo.requiredApprovals ?? 0 },
    { conflictOk: true },
  );
  if (created.status === 409) {
    if (!(await seededWhole(simUrl, seed, demoToken)))
      throw new SeedError(
        `El repositorio ${repo} quedó sembrado a medias (una corrida anterior se cortó): hay que empezar de cero, con scripts/demo.sh down y up.`,
      );

    log(`El repositorio ${repo} ya estaba sembrado: no se vuelve a sembrar.`);
    return;
  }
  log(`Repositorio ${repo} creado.`);

  for (const issue of seed.issues) {
    const token = tokenOf(seed, issue.by);
    const { data } = await call<{ number: number }>(
      simUrl,
      `abrir el issue «${issue.title}»`,
      `/repos/${repo}/issues`,
      { title: issue.title, body: issue.body },
      { token },
    );

    if (issue.state === 'closed')
      await call(simUrl, `cerrar el issue «${issue.title}»`, `/repos/${repo}/issues/${data.number}`, { state: 'closed' }, { token, method: 'PATCH' });
    log(`Issue #${data.number} «${issue.title}»${issue.state === 'closed' ? ', cerrado' : ''}.`);
  }

  for (const pull of seed.pulls) await seedPull(simUrl, seed, pull, log);
}

// Whether the repo has every issue, pull request and review thread of the seed.
async function seededWhole(simUrl: string, seed: DemoSeed, token: string): Promise<boolean> {
  const repo = seed.repo.fullName;
  const get = async <T>(what: string, path: string) => (await call<T>(simUrl, what, path, undefined, { token, method: 'GET' })).data;
  const items = await get<Array<{ number: number; title: string; state: string; pull_request?: unknown }>>(
    `leer los issues de ${repo}`,
    `/repos/${repo}/issues?state=all&per_page=100`,
  );
  const issues = items.filter((i) => !i.pull_request);
  const sameIssues = seed.issues.every((want) => issues.some((i) => i.title === want.title && i.state === (want.state ?? 'open')));
  if (!sameIssues || issues.length !== seed.issues.length) return false;

  for (const pull of seed.pulls) {
    const found = items.find((i) => i.pull_request && i.title === pull.title);
    if (!found) return false;

    const comments = await get<unknown[]>(`leer los comentarios del pull request #${found.number}`, `/repos/${repo}/pulls/${found.number}/comments`);
    if (comments.length < (pull.threads ?? []).length) return false;
  }

  return true;
}

async function seedPull(simUrl: string, seed: DemoSeed, pull: DemoSeed['pulls'][number], log: (line: string) => void): Promise<void> {
  const repo = seed.repo.fullName;

  await call(simUrl, `subir la rama ${pull.branch}`, `/_sim/repos/${repo}/commits`, { branch: pull.branch, files: pull.files, message: pull.title });
  const { data } = await call<{ number: number; head: { sha: string } }>(
    simUrl,
    `abrir el pull request «${pull.title}»`,
    `/repos/${repo}/pulls`,
    { title: pull.title, head: pull.branch, base: 'main', body: '' },
    { token: tokenOf(seed, pull.by) },
  );
  log(`Pull request #${data.number} «${pull.title}».`);

  for (const thread of pull.threads ?? []) {
    await call(
      simUrl,
      `comentar ${thread.path} en el pull request #${data.number}`,
      `/repos/${repo}/pulls/${data.number}/comments`,
      { body: thread.body, commit_id: data.head.sha, path: thread.path, line: thread.line, side: 'RIGHT' },
      { token: tokenOf(seed, thread.by) },
    );
    log(`Hilo de ${thread.by} en ${thread.path}.`);
  }
}
