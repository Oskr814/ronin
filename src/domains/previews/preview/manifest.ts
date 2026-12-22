import { join, normalize } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { APP_MANIFEST_FILE, composeEnvTemplates, publicizeTemplate, publicPortsIn, storedManifest } from '@domains/runtime/manifest.js';
import { adoptRepoManifest } from '@domains/runtime/manifest-store.js';
import type { AppSession, AppStep } from '@domains/runtime/types.js';

// Read the way appUp renders them: a `start` step's env goes through
// publicizeTemplate.
function stepTemplates(step: AppStep): string[] {
  if ('run' in step) return [step.run, ...Object.values(step.env ?? {})];
  if ('start' in step) return [step.start, ...Object.values(step.env ?? {}).map(publicizeTemplate)];
  if ('wait' in step) return [step.wait];
  return [];
}

// What has to be on the tailnet for the app to work from another machine:
// the page itself (baseUrl's port) first, then every port the app hands to
// the browser — a loopback URL in a `start` step's env (the API an SPA
// calls) or in `compose.env`, or anything the manifest marks `{{public.…}}` explicitly.
export function previewPorts(session: Pick<AppSession, 'app' | 'ctx' | 'baseUrl'>): number[] {
  const basePort = Number(new URL(session.baseUrl).port);
  if (!basePort) throw new Error(`el baseUrl de la aplicación (${session.baseUrl}) no tiene un puerto explícito`);
  const templates = [...session.app.steps.flatMap(stepTemplates), ...Object.values(composeEnvTemplates(session.app)).flatMap(Object.values)];
  const declared = templates.flatMap((t) => publicPortsIn(t, session.ctx));
  return [...new Set([basePort, ...declared])];
}

// Which manifest brings the preview up. ronin's (#925) whenever it keeps
// one: it wins whole, for every branch. While it keeps none, the repo's
// ronin.app.json is where it starts from: the PR's own when the PR changes
// it, and otherwise its base's. A PR branched before a fix to the manifest
// (Contoso/contoso#367, from before ALLOWED_DEV_ORIGINS) would otherwise
// bring the app up broken, and ronin never brings its own PRs up to date
// with their base.
export function chooseManifest(
  changedByPr: boolean,
  base: string | null,
  head: string | null,
  stored: string | null = null,
): { raw: string; from: 'pr' | 'base' | 'ronin' } | null {
  if (stored !== null) return { raw: stored, from: 'ronin' };
  if (changedByPr && head !== null) return { raw: head, from: 'pr' };
  if (base !== null) return { raw: base, from: 'base' };

  return head !== null ? { raw: head, from: 'pr' } : null;
}

// Neither ronin nor the repo has a manifest: ronin's agent writes the first
// one (repair.ts).
export class NoManifestError extends Error {
  constructor(base: string) {
    super(
      `ronin no guarda un manifiesto de aplicaciones para este repositorio, y ni este pull request ni \`${base}\` tienen un ${APP_MANIFEST_FILE}: no sé cómo levantar la aplicación`,
    );
    this.name = 'NoManifestError';
  }
}

// From the shared repo, by commit, like every git ronin runs about the PR:
// never from the checkout, which the agent can write (#257). The base's,
// read while ronin keeps none, is taken in as ronin's: from then on it's
// ronin's to keep. A PR's own isn't, until it's merged.
export async function previewManifest(pr: Pick<PreviewChange, 'base' | 'headSha'>): Promise<string> {
  const repo = activeRepo().productRepoPath;
  await host().exec('git', ['fetch', 'origin', pr.base], { cwd: repo });
  const stored = storedManifest(activeRepo())?.raw ?? null;
  if (stored !== null) {
    log.info(`preview: ${APP_MANIFEST_FILE} guardado en ronin`);
    return stored;
  }

  const baseRef = `origin/${pr.base}`;
  const mergeBase = (await host().exec('git', ['merge-base', baseRef, pr.headSha], { cwd: repo })).stdout.trim();
  // Exit code 1 means there's a difference.
  const changedByPr = await host()
    .exec('git', ['diff', '--quiet', mergeBase, pr.headSha, '--', APP_MANIFEST_FILE], { cwd: repo })
    .then(
      () => false,
      () => true,
    );
  const show = (ref: string) =>
    host()
      .exec('git', ['show', `${ref}:${APP_MANIFEST_FILE}`], { cwd: repo, maxBuffer: 10 * 1024 * 1024 })
      .then(
        ({ stdout }) => stdout,
        () => null,
      );
  const base = await show(baseRef);
  const head = await show(pr.headSha);
  const chosen = chooseManifest(changedByPr, base, head);
  if (!chosen) throw new NoManifestError(pr.base);

  log.info(`preview: ${APP_MANIFEST_FILE} ${chosen.from === 'pr' ? 'del pull request' : `de ${pr.base}`}`);
  if (chosen.from === 'base') {
    await adoptRepoManifest(activeRepo().productRepo, chosen.raw, baseRef).catch((error) =>
      log.error(`preview: no se pudo guardar en ronin el ${APP_MANIFEST_FILE} de ${pr.base}`, error),
    );
  }

  return chosen.raw;
}

// The files that changed between two commits, as repo paths. A force-push
// still diffs fine as long as the old commit is still in the repo: it was
// the preview's own checkout.
export async function changedFiles(from: string, to: string): Promise<string[]> {
  const { stdout } = await host().exec('git', ['diff', '--name-only', from, to], { cwd: activeRepo().productRepoPath, maxBuffer: 10 * 1024 * 1024 });
  return stdout.split('\n').filter(Boolean);
}

// What the PR changes against its base (previewManifest already fetched it),
// to tell which app it's about. Nothing when it can't be compared: then the
// app has to be named.
export async function prFiles(pr: Pick<PreviewChange, 'base' | 'headSha'>): Promise<string[]> {
  try {
    const mergeBase = (await host().exec('git', ['merge-base', `origin/${pr.base}`, pr.headSha], { cwd: activeRepo().productRepoPath })).stdout.trim();
    return await changedFiles(mergeBase, pr.headSha);
  } catch {
    return [];
  }
}

// `/preview backoffice un cliente con 40 catálogos`, `/preview un cliente
// con 40 catálogos` and `/preview` all work: the first word is the app only
// when the manifest has an app by that name; otherwise it's the manifest's
// only app, or the only one the PR touches (`touched`), and everything is the
// instruction for the data.
//
// `undeclared`: folders next to the manifest's apps that it doesn't declare
// (apps/backoffice beside apps/webapp). Text that names one is asking for an
// app ronin can't bring up, so it stops instead of bringing up another one.
// Naming a declared app first still goes through, for when the word was
// about the data. `implicit`: the manifest's only app, picked without the PR
// or the text saying so.
export function resolvePreviewArgs(
  args: string | undefined,
  appNames: string[],
  touched: string[] = [],
  undeclared: string[] = [],
): { appName: string; instruction?: string; implicit?: true } {
  const text = (args ?? '').trim();
  const first = text.split(/\s+/)[0];
  const named = appNames.find((name) => name.toLowerCase() === first.toLowerCase());
  if (named) {
    const instruction = text.slice(first.length).trim();
    return instruction ? { appName: named, instruction } : { appName: named };
  }

  const words = new Set(text.toLowerCase().split(/[^\p{L}\p{N}_-]+/u));
  const missing = undeclared.find((folder) => words.has(folder.toLowerCase()));
  if (missing) {
    throw new Error(
      `el ${APP_MANIFEST_FILE} no declara la aplicación «${missing}» (solo ${appNames.join(', ')}), así que no se puede levantar: hay que agregarla al manifiesto. Si «${missing}» era parte de lo que hay que preparar, pide \`/preview ${appNames[0]} <qué preparar>\``,
    );
  }

  const only = appNames.length === 1 ? appNames[0] : touched.length === 1 ? touched[0] : null;
  if (!only) {
    const which = touched.length > 1 ? `y este pull request toca ${touched.join(' y ')}` : 'y este pull request no toca la carpeta de ninguna';
    throw new Error(`hay varias aplicaciones en ${APP_MANIFEST_FILE} (${appNames.join(', ')}) ${which}: pide \`/preview <app>\``);
  }

  const implicit = appNames.length === 1 && !touched.includes(only) ? { implicit: true as const } : {};
  return text ? { appName: only, instruction: text, ...implicit } : { appName: only, ...implicit };
}

// The folders next to the manifest's apps (the other entries of apps/, when
// the manifest declares apps/webapp) that no app of the manifest lives in.
export async function undeclaredAppFolders(dir: string, apps: Record<string, { path: string }>): Promise<string[]> {
  const folders = Object.values(apps).map((app) =>
    normalize(app.path)
      .replace(/^\.\/?/, '')
      .replace(/\/+$/, ''),
  );
  const declared = new Set([...folders.map((folder) => folder.split('/').pop() ?? ''), ...Object.keys(apps)].map((name) => name.toLowerCase()));
  const parents = [...new Set(folders.filter((folder) => folder.includes('/')).map((folder) => folder.slice(0, folder.lastIndexOf('/'))))];
  const found: string[] = [];
  for (const parent of parents) {
    const entries = await host()
      .fs.readdir(join(dir, parent), { withFileTypes: true })
      .catch(() => []);
    for (const entry of entries) if (entry.isDirectory() && !declared.has(entry.name.toLowerCase())) found.push(entry.name);
  }

  return found;
}
