import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { isQuotaWait, logQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getPullRequestStatus } from '@platform/github/github.js';
import { closingRefs } from '@platform/github/pr-body.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { listRequestRecords } from '@domains/model/requests/read.js';
import { APP_MANIFEST_FILE } from '@domains/runtime/manifest.js';
import { recordFoundReleases } from '../deploy.js';
import { getDeploy, listDeploys } from '../store.js';
import type { DeployRecord } from '@domains/deploys/types.js';
import { announceUpdate } from './announce.js';
import { updateTask } from './prompts.js';
import type { UpdateApp, UpdateItem, UpdateSection } from './types.js';
import { downloadImage, MAX_IMAGES_PER_ITEM } from './media.js';
import { claimWriting, getUpdate, MAX_ATTEMPTS, saveUpdate, SECTIONS, updateMediaDir } from './store.js';

// Writes a release's entry in Novedades (#462): the write-update run reads
// its PRs and leaves a summary per app and an item per change people will
// notice; ronin checks it, keeps it, and announces the update if its deploy
// is already live. Inside withActiveRepo; never throws: a release whose entry
// fails is still announced, without it.

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-|-$/g, '');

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
  return Object.entries(repo.portal?.apps ?? {}).map(([id, app]) => ({
    id,
    name: app.name,
    ...(app.description ? { description: app.description } : {}),
    ...(paths[id] ? { path: paths[id] } : {}),
  }));
}

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

// The run's JSON, only what has a usable shape: apps of the portal, PRs of
// the release, the old changelog's sections. Each item's image links are
// kept apart: ronin downloads them (media.ts).
export interface ParsedUpdate {
  title?: string;
  description?: string;
  items: Array<UpdateItem & { imageUrls: string[] }>;
}

export function parseUpdate(raw: string, apps: string[], prs: number[]): ParsedUpdate {
  const v = JSON.parse(raw) as { titulo?: unknown; descripcion?: unknown; items?: unknown };
  const items: ParsedUpdate['items'] = [];
  for (const item of Array.isArray(v.items) ? v.items.slice(0, 40) : []) {
    const i = (item ?? {}) as Record<string, unknown>;
    const title = str(i.titulo, 200);
    const text = str(i.texto, 800);
    const app = typeof i.app === 'string' && apps.includes(i.app) ? i.app : undefined;
    if (!title || !text || !app) continue;
    const section = SECTIONS.includes(i.seccion as UpdateSection) ? (i.seccion as UpdateSection) : 'nuevo';
    const imageUrls = (Array.isArray(i.imagenes) ? i.imagenes : []).filter((u): u is string => typeof u === 'string').slice(0, MAX_IMAGES_PER_ITEM);
    items.push({ title, text, app, pr: typeof i.pr === 'number' && prs.includes(i.pr) ? i.pr : null, section, imageUrls });
  }
  // Without items there's nothing to announce, so no headline either.
  if (!items.length) return { items };
  const title = str(v.titulo, 200) ?? items[0].title;
  const description = str(v.descripcion, 800);
  return { title, ...(description ? { description } : {}), items };
}

// Each item's screenshots, into ronin's data dir: the ones that could be
// downloaded, by file name.
async function withImages(repo: string, tag: string, items: ParsedUpdate['items']): Promise<UpdateItem[]> {
  const dir = updateMediaDir(repo, tag);
  const out: UpdateItem[] = [];
  for (const [n, { imageUrls, ...item }] of items.entries()) {
    const images: string[] = [];
    for (const [k, url] of imageUrls.entries()) {
      const file = await downloadImage(url, repo, dir, `${n + 1}-${k + 1}`);
      if (file) images.push(file);
    }
    out.push({ ...item, ...(images.length ? { images } : {}) });
  }
  return out;
}

// The issues each PR names: what makes a big request's item theirs.
async function prIssuesOf(prs: number[]): Promise<Record<string, number[]>> {
  const out: Record<string, number[]> = {};
  for (const pr of prs) {
    const body = await getPullRequestStatus(pr).then(
      (p) => p.body ?? '',
      () => '',
    );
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
    const requests = (await listRequestRecords([record.repo]))
      .filter((r) => record.pedidos.includes(r.number))
      .map((r) => ({ number: r.number, title: r.title }));
    await runAgentTask(updateTask({ type: 'write-update', tag: record.tag, changes: record.changes, apps, requests, dir, outputPath }));
    const written = parseUpdate(
      await readFile(outputPath, 'utf8'),
      apps.map((a) => a.id),
      prs,
    );
    const items = await withImages(record.repo, record.tag, written.items);
    await saveUpdate({
      ...entry,
      ...(written.title ? { title: written.title } : {}),
      ...(written.description ? { description: written.description } : {}),
      items,
      prIssues: await prIssuesOf([...new Set(items.flatMap((i) => (i.pr ? [i.pr] : [])))]),
      state: 'ready',
      writtenAt: new Date().toISOString(),
    });
    log.info(`novedades: ${record.tag} de ${record.repo} quedó escrita (${written.items.length} ítems)`);
  } catch (error) {
    const message = (error as Error).message?.split('\n')[0]?.slice(0, 300) ?? String(error);
    // Cut by the quota: the try doesn't count and nobody is told, it's
    // written once the quota is back (#508).
    if (isQuotaWait(error)) {
      logQuotaWait(`novedades: ${record.tag}`, error);
      await saveUpdate({ ...entry, state: 'failed', error: message, attempts: Math.max(0, entry.attempts - 1) }).catch(() => {});
      return;
    }
    await saveUpdate({ ...entry, state: 'failed', error: message }).catch(() => {});
    await notifyBlocker({
      issueUrl: record.url || `https://github.com/${record.repo}/releases/tag/${record.tag}`,
      reason: `No se pudo escribir la novedad de ${record.tag} (intento ${entry.attempts}): ${message}`,
    }).catch(() => {});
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
  // Without quota none is claimed, so none spends a try (#508).
  if (await quotaWait()) return [];

  await recordFoundReleases(now).catch((error) =>
    log.error(`novedades: no se pudieron buscar los releases hechos fuera de ronin en ${repo.productRepo}`, error),
  );
  const out: DeployRecord[] = [];
  for (const record of await listDeploys(repo.productRepo)) {
    if (record.prerelease || now - Date.parse(record.at) > WRITE_WITHIN_MS) continue;
    const entry = await getUpdate(record.repo, record.tag);
    if (!entry || (entry.state === 'failed' && entry.attempts < MAX_ATTEMPTS)) out.push(record);
  }
  return out;
}
