import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getPullRequestStatus } from '@platform/github/github.js';
import { closingRefs } from '@platform/github/pr-body.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { listRequests } from '../portal/requests.js';
import { APP_MANIFEST_FILE } from '../product-app/manifest.js';
import { recordFoundReleases } from '../deploys/deploy.js';
import { getDeploy, listDeploys, type DeployRecord } from '../deploys/store.js';
import { announceUpdate } from './announce.js';
import { updateTask, type UpdateApp } from './prompts.js';
import { claimWriting, getUpdate, MAX_ATTEMPTS, saveUpdate, type UpdateEntry, type UpdateItem } from './store.js';

// Writes a release's entry in Novedades (#462): the write-update run reads
// its PRs and leaves a summary per app and an item per change people will
// notice; ronin checks it, keeps it, and announces the update if its deploy
// is already live. Inside withActiveRepo; never throws: a release whose entry
// fails is still announced, without it.

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-|-$/g, '');

// The portal's apps of the repo, with their folder from ronin.app.json at the
// release's commit.
async function portalApps(sha: string): Promise<UpdateApp[]> {
  const repo = activeRepo();
  let paths: Record<string, string> = {};
  try {
    const { stdout } = await host().exec('git', ['show', `${sha}:${APP_MANIFEST_FILE}`], { cwd: repo.productRepoPath });
    const manifest = JSON.parse(stdout) as { apps?: Record<string, { path?: unknown }> };
    paths = Object.fromEntries(Object.entries(manifest.apps ?? {}).flatMap(([id, app]) => (typeof app?.path === 'string' ? [[id, app.path]] : [])));
  } catch {
    // Without the manifest, the agent tells the apps by their names.
  }
  return Object.entries(repo.portal?.apps ?? {}).map(([id, app]) => ({ id, name: app.name, ...(app.description ? { description: app.description } : {}), ...(paths[id] ? { path: paths[id] } : {}) }));
}

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

// The run's JSON, only what has a usable shape: apps of the portal, PRs of
// the release.
export function parseUpdate(raw: string, apps: string[], prs: number[]): Pick<UpdateEntry, 'summaries' | 'items'> {
  const v = JSON.parse(raw) as { resumenes?: unknown; items?: unknown };
  const summaries: Record<string, string> = {};
  if (v.resumenes && typeof v.resumenes === 'object') {
    for (const [app, text] of Object.entries(v.resumenes as Record<string, unknown>)) {
      const s = str(text, 800);
      if (apps.includes(app) && s) summaries[app] = s;
    }
  }
  const items: UpdateItem[] = [];
  for (const item of Array.isArray(v.items) ? v.items.slice(0, 40) : []) {
    const i = (item ?? {}) as Record<string, unknown>;
    const title = str(i.titulo, 200);
    const text = str(i.texto, 800);
    const app = typeof i.app === 'string' && apps.includes(i.app) ? i.app : undefined;
    if (!title || !text || !app) continue;
    items.push({ title, text, app, pr: typeof i.pr === 'number' && prs.includes(i.pr) ? i.pr : null });
  }
  // A summary only for an app with items.
  for (const app of Object.keys(summaries)) if (!items.some((i) => i.app === app)) delete summaries[app];
  return { summaries, items };
}

// The issues each PR names: what makes a big request's item theirs.
async function prIssuesOf(prs: number[]): Promise<Record<string, number[]>> {
  const out: Record<string, number[]> = {};
  for (const pr of prs) {
    const body = await getPullRequestStatus(pr).then((p) => p.body ?? '', () => '');
    const issues = new Set<number>();
    for (const ref of closingRefs(body)) if (/^#\d+$/.test(ref)) issues.add(Number(ref.slice(1)));
    for (const m of body.matchAll(/\bParte de #(\d+)\b/gi)) issues.add(Number(m[1]));
    if (issues.size) out[pr] = [...issues];
  }
  return out;
}

export async function writeUpdate(record: DeployRecord): Promise<void> {
  const entry = await claimWriting(record.repo, record.tag);
  if (!entry) return;
  // Where the repo's checkouts are, as for the portal's sealed runs: the
  // agent's user can't even enter ronin's data dir, so a folder there left
  // the run with no working directory and nowhere to write.
  const dir = join(activeRepo().worktreeBasePath, 'update-out', slug(record.tag));
  const outputPath = join(dir, 'update.json');
  const prs = record.changes.flatMap((c) => (c.pr ? [c.pr] : []));
  try {
    await host().fs.mkdir(dir, { recursive: true });
    await host().fs.rm(outputPath, { force: true });
    const apps = await portalApps(record.sha);
    const requests = (await listRequests()).filter((r) => record.pedidos.includes(r.number)).map((r) => ({ number: r.number, title: r.title }));
    await runAgentTask(updateTask({ type: 'write-update', tag: record.tag, changes: record.changes, apps, requests, dir, outputPath }));
    const written = parseUpdate(await readFile(outputPath, 'utf8'), apps.map((a) => a.id), prs);
    await saveUpdate({ ...entry, ...written, prIssues: await prIssuesOf([...new Set(written.items.flatMap((i) => (i.pr ? [i.pr] : [])))]), state: 'ready', writtenAt: new Date().toISOString() });
    log.info(`novedades: ${record.tag} de ${record.repo} quedó escrita (${written.items.length} ítems)`);
  } catch (error) {
    const message = (error as Error).message?.split('\n')[0]?.slice(0, 300) ?? String(error);
    await saveUpdate({ ...entry, state: 'failed', error: message }).catch(() => {});
    await notifyBlocker({ issueUrl: record.url || `https://github.com/${record.repo}/releases/tag/${record.tag}`, reason: `No se pudo escribir la novedad de ${record.tag} (intento ${entry.attempts}): ${message}` }).catch(() => {});
  }
  // Its deploy may have ended while it was being written.
  const now = await getDeploy(record.repo, record.tag);
  if (now) await announceUpdate(now).catch((error) => log.error(`novedades: no se pudo anunciar ${record.tag}`, error));
}

// How far back a release still gets its entry written (#462).
export const WRITE_WITHIN_MS = 3 * 24 * 60 * 60_000;

// The releases whose entry is still to be written: real ones (not a
// pre-release) of the last days, with none, or one that failed with a try
// left. A release made on GitHub gets its record first (recordFoundReleases).
export async function updatesToWrite(now = Date.now()): Promise<DeployRecord[]> {
  const repo = activeRepo();
  if (!repo.deploy || !repo.portal) return [];
  await recordFoundReleases(now).catch((error) => log.error(`novedades: no se pudieron buscar los releases hechos fuera de ronin en ${repo.productRepo}`, error));
  const out: DeployRecord[] = [];
  for (const record of await listDeploys(repo.productRepo)) {
    if (record.prerelease || now - Date.parse(record.at) > WRITE_WITHIN_MS) continue;
    const entry = await getUpdate(record.repo, record.tag);
    if (!entry || (entry.state === 'failed' && entry.attempts < MAX_ATTEMPTS)) out.push(record);
  }
  return out;
}
