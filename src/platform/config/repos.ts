import type { RepoEntry, AgentDefaults, DeployConfig, PortalRepoConfig } from '../agents/repo-context.js';
import { log } from '../logger.js';
import { getDb } from '../db/db.js';
import { reposInDb } from './repos-store.js';

// The same top as tick.concurrency's in Ajustes (platform/config/settings.ts).
export const MAX_REPO_CONCURRENCY = 10;

// The own model's flags of a repo (#501, §8). `import`, `write`, `decide`
// and `reflect` were the steps to turn on one by one; since plan B (B2a and
// B2c) they're always on, and a repo's configuration that still has them
// loads as before. `commentOrders` too: since #831 no order is read in a
// comment, so it decides nothing.
const MODEL_FLAGS = ['import', 'write', 'reflect', 'commentOrders'];
const DECIDE_VALUES: unknown[] = [undefined, false, true, 'shadow'];

// The repos ronin works on, from the database (#662, repos-store.ts): what
// Ajustes → Workspaces adds. None yet (a new installation) is an empty list.
export async function loadRepos(): Promise<RepoEntry[]> {
  const stored = await reposInDb(getDb());

  return stored ? validateRepos(stored) : [];
}

// The same checks loadRepos makes, for a list about to be written (the
// dashboard's Ajustes → Repos, #174): what doesn't pass is never saved.
export function validateRepos(parsed: unknown): RepoEntry[] {
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('la lista de repositorios debe tener al menos uno');
  }

  const entries = parsed.map((entry, i) => validateEntry(entry, i));

  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.productRepo)) {
      throw new Error(`la lista tiene el repositorio "${entry.productRepo}" duplicado — cada productRepo debe aparecer una sola vez`);
    }
    seen.add(entry.productRepo);
  }

  return entries;
}

// The bitácora's switches (#437): lists of app names, and `code` (#442),
// for the whole repo.
function validateKnowledge(value: unknown, where: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} debe ser un objeto`);
  for (const [key, list] of Object.entries(value)) {
    if (key === 'code') {
      if (typeof list !== 'boolean') throw new Error(`${where}.code debe ser true o false`);
      continue;
    }
    if (key !== 'portalOff' && key !== 'previews') throw new Error(`${where}.${key} no existe (son portalOff, previews y code)`);
    if (!Array.isArray(list) || list.some((a) => typeof a !== 'string' || a.length === 0))
      throw new Error(`${where}.${key} debe ser una lista de nombres de aplicaciones`);
  }
}

function validateEntry(entry: unknown, index: number): RepoEntry {
  if (typeof entry !== 'object' || entry === null) {
    throw new Error(`el repositorio ${index + 1} no es un objeto`);
  }
  const {
    productRepo,
    productRepoPath,
    claudeConfigDir,
    codex,
    worktreeBaseRef,
    explore,
    exploreNightlyOff,
    knowledge,
    agent,
    linear,
    portal,
    deploy,
    autoMerge,
    mergeAsAdmin,
    concurrency,
    apiFallback,
    model,
    appManifest,
  } = entry as Record<string, unknown>;
  if (apiFallback !== undefined) warnApiFallback(productRepo);
  // Where a message points: the repo, once it has a name.
  const where = typeof productRepo === 'string' && productRepo ? productRepo : `repositorio ${index + 1}`;

  if (typeof productRepo !== 'string' || productRepo.length === 0) {
    throw new Error(`repositorio ${index + 1}.productRepo falta o no es un string`);
  }
  if (typeof productRepoPath !== 'string' || productRepoPath.length === 0) {
    throw new Error(`${where}.productRepoPath falta o no es un string`);
  }
  if (claudeConfigDir !== undefined && typeof claudeConfigDir !== 'string') {
    throw new Error(`${where}.claudeConfigDir debe ser un string si está presente`);
  }
  if (
    codex !== undefined &&
    (typeof codex !== 'object' || codex === null || typeof (codex as any).account !== 'string' || typeof (codex as any).home !== 'string')
  ) {
    throw new Error(`${where}.codex debe ser { "account": "…", "home": "…" }`);
  }
  if (worktreeBaseRef !== undefined && typeof worktreeBaseRef !== 'string') {
    throw new Error(`${where}.worktreeBaseRef debe ser un string si está presente`);
  }
  if (explore !== undefined && (!Array.isArray(explore) || explore.some((a) => typeof a !== 'string' || a.length === 0))) {
    throw new Error(`${where}.explore debe ser una lista de nombres de aplicaciones (de ronin.app.json)`);
  }
  if (
    exploreNightlyOff !== undefined &&
    (!Array.isArray(exploreNightlyOff) || exploreNightlyOff.some((a) => typeof a !== 'string' || !((explore as string[] | undefined) ?? []).includes(a)))
  ) {
    throw new Error(`${where}.exploreNightlyOff debe ser una lista de aplicaciones que están en explore`);
  }
  if (knowledge !== undefined) validateKnowledge(knowledge, `${where}.knowledge`);
  if (autoMerge !== undefined && typeof autoMerge !== 'boolean') {
    throw new Error(`${where}.autoMerge debe ser true o false si está presente`);
  }
  // Its text is checked as a manifest where it's written (Ajustes, the CLI,
  // a preview's agent): here, only its shape.
  if (appManifest !== undefined) validateStoredManifest(appManifest, `${where}.appManifest`);
  if (mergeAsAdmin !== undefined && typeof mergeAsAdmin !== 'boolean') {
    throw new Error(`${where}.mergeAsAdmin debe ser true o false si está presente`);
  }
  if (concurrency !== undefined && (!Number.isInteger(concurrency) || (concurrency as number) < 1 || (concurrency as number) > MAX_REPO_CONCURRENCY)) {
    throw new Error(`${where}.concurrency debe ser un entero entre 1 y ${MAX_REPO_CONCURRENCY} si está presente`);
  }
  if (
    model !== undefined &&
    (typeof model !== 'object' ||
      model === null ||
      Array.isArray(model) ||
      Object.entries(model).some(([k, v]) =>
        k === 'decide' ? !DECIDE_VALUES.includes(v) : !MODEL_FLAGS.includes(k) || (v !== undefined && typeof v !== 'boolean'),
      ))
  ) {
    throw new Error(`${where}.model debe ser { "commentOrders": true | false }`);
  }

  return {
    productRepo,
    productRepoPath,
    claudeConfigDir,
    ...(codex !== undefined ? { codex: codex as NonNullable<RepoEntry['codex']> } : {}),
    worktreeBaseRef,
    ...(explore !== undefined ? { explore: explore as string[] } : {}),
    ...(exploreNightlyOff !== undefined ? { exploreNightlyOff: exploreNightlyOff as string[] } : {}),
    ...(knowledge !== undefined ? { knowledge: knowledge as NonNullable<RepoEntry['knowledge']> } : {}),
    ...(agent !== undefined ? { agent: validateAgent(agent, `${where}.agent`) } : {}),
    ...(linear !== undefined ? { linear: validateLinear(linear, `${where}.linear`) } : {}),
    ...(portal !== undefined ? { portal: validatePortal(portal, `${where}.portal`) } : {}),
    ...(deploy !== undefined ? { deploy: validateDeploy(deploy, `${where}.deploy`) } : {}),
    ...(autoMerge !== undefined ? { autoMerge } : {}),
    ...(mergeAsAdmin !== undefined ? { mergeAsAdmin } : {}),
    ...(concurrency !== undefined ? { concurrency: concurrency as number } : {}),
    ...(model !== undefined ? { model: model as NonNullable<RepoEntry['model']> } : {}),
    ...(appManifest !== undefined ? { appManifest: appManifest as NonNullable<RepoEntry['appManifest']> } : {}),
  };
}

// A version of the manifest: { text, by, at, why? }.
function isManifestVersion(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  const v = value as Record<string, unknown>;
  if (['text', 'by', 'at'].some((k) => typeof v[k] !== 'string' || !v[k])) return false;

  return v.why === undefined || typeof v.why === 'string';
}

function validateStoredManifest(value: unknown, where: string): void {
  if (!isManifestVersion(value)) throw new Error(`${where} debe ser { "text": "…", "by": "…", "at": "…", "why"?: "…" }`);

  const history = (value as Record<string, unknown>).history;
  if (history !== undefined && (!Array.isArray(history) || !history.every(isManifestVersion))) {
    throw new Error(`${where}.history debe ser una lista de versiones { "text", "by", "at", "why"? }`);
  }
}

function validateDeploy(deploy: unknown, where: string): DeployConfig {
  if (typeof deploy !== 'object' || deploy === null || Array.isArray(deploy))
    throw new Error(`${where} debe ser un objeto ({} si no usa pre-releases ni pull requests elegidos)`);
  const { prerelease, selective, auto, ...rest } = deploy as Record<string, unknown>;
  const unknownKeys = Object.keys(rest);
  if (unknownKeys.length > 0) throw new Error(`${where} tiene campos desconocidos: ${unknownKeys.join(', ')} (válidos: prerelease, selective, auto)`);
  if (prerelease !== undefined && typeof prerelease !== 'boolean') throw new Error(`${where}.prerelease debe ser true o false`);
  if (selective !== undefined && typeof selective !== 'boolean') throw new Error(`${where}.selective debe ser true o false`);
  if (
    auto !== undefined &&
    (typeof auto !== 'object' || auto === null || typeof (auto as { tag?: unknown }).tag !== 'string' || Object.keys(auto).some((k) => k !== 'tag'))
  ) {
    throw new Error(`${where}.auto debe ser { "tag": "<patrón>" }, por ejemplo { "tag": "v{major}.{minor}.{patch+1}" }`);
  }
  return {
    ...(prerelease !== undefined ? { prerelease } : {}),
    ...(selective !== undefined ? { selective } : {}),
    ...(auto !== undefined ? { auto: { tag: (auto as { tag: string }).tag } } : {}),
  };
}

function validatePortal(portal: unknown, where: string): PortalRepoConfig {
  if (typeof portal !== 'object' || portal === null || Array.isArray(portal)) throw new Error(`${where} debe ser un objeto`);
  const { name, apps, notifyTo, ...rest } = portal as Record<string, unknown>;
  const unknownKeys = Object.keys(rest);
  if (unknownKeys.length > 0) throw new Error(`${where} tiene campos desconocidos: ${unknownKeys.join(', ')} (válidos: name, apps, notifyTo)`);
  if (typeof name !== 'string' || !name.trim())
    throw new Error(`${where}.name debe ser el nombre con el que el portal muestra el repositorio (p. ej. "Northwind")`);
  if (typeof apps !== 'object' || apps === null || Array.isArray(apps) || Object.keys(apps).length === 0) {
    throw new Error(`${where}.apps debe ser un objeto aplicación de ronin.app.json → { name, description? }`);
  }
  for (const [app, value] of Object.entries(apps)) {
    const { name: appName, description, ...extra } = (value ?? {}) as Record<string, unknown>;
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      typeof appName !== 'string' ||
      !appName.trim() ||
      (description !== undefined && typeof description !== 'string') ||
      Object.keys(extra).length > 0
    ) {
      throw new Error(`${where}.apps.${app} debe ser { name, description? }`);
    }
  }
  if (
    notifyTo !== undefined &&
    (!Array.isArray(notifyTo) || notifyTo.length === 0 || notifyTo.some((a) => typeof a !== 'string' || !/^[^\s@,]+@[^\s@,]+$/.test(a)))
  ) {
    throw new Error(`${where}.notifyTo debe ser una lista de correos (p. ej. ["ana@x.com", "luis@x.com"])`);
  }
  return { name, apps: apps as PortalRepoConfig['apps'], ...(notifyTo !== undefined ? { notifyTo: notifyTo as string[] } : {}) };
}

function validateLinear(linear: unknown, where: string): NonNullable<RepoEntry['linear']> {
  if (typeof linear !== 'object' || linear === null || Array.isArray(linear)) throw new Error(`${where} debe ser un objeto`);
  const { apiKeyEnv, explorationProject, ...rest } = linear as Record<string, unknown>;
  const unknownKeys = Object.keys(rest);
  if (unknownKeys.length > 0) throw new Error(`${where} tiene campos desconocidos: ${unknownKeys.join(', ')} (válidos: apiKeyEnv, explorationProject)`);
  if (typeof apiKeyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(apiKeyEnv))
    throw new Error(`${where}.apiKeyEnv debe ser el nombre de una variable de .env (p. ej. LINEAR_API_KEY_NORTHWIND)`);
  if (explorationProject !== undefined && (!isStringMap(explorationProject) || Object.values(explorationProject).some((v) => !v.trim()))) {
    throw new Error(`${where}.explorationProject debe ser un objeto aplicación → proyecto de Linear (nombre o id)`);
  }
  return { apiKeyEnv, ...(explorationProject !== undefined ? { explorationProject: explorationProject as Record<string, string> } : {}) };
}

// The API fallback (#421) is gone (#508): a repo's configuration that still has it
// loads as if it didn't, and the log says once per repo to take it out,
// with the key it named in .env.
const warnedApiFallback = new Set<string>();
function warnApiFallback(repo: unknown): void {
  const name = String(repo);
  if (warnedApiFallback.has(name)) return;

  warnedApiFallback.add(name);
  log.info(`${name}: su configuración tiene apiFallback, que ya no existe: se ignora. Se puede borrar su ANTHROPIC_API_KEY_<REPO> de .env.`);
}

const isStringMap = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((v) => typeof v === 'string');

// An empty string is allowed everywhere, like in the env vars: "whatever the
// Claude config of this account says".
function validateAgent(agent: unknown, where: string): AgentDefaults {
  if (typeof agent !== 'object' || agent === null || Array.isArray(agent)) throw new Error(`${where} debe ser un objeto`);
  const { model, effort, tiers, models, efforts, reviewWorkerModel, ...rest } = agent as Record<string, unknown>;
  const unknownKeys = Object.keys(rest);
  if (unknownKeys.length > 0)
    throw new Error(`${where} tiene campos desconocidos: ${unknownKeys.join(', ')} (válidos: model, effort, tiers, models, efforts, reviewWorkerModel)`);
  for (const [name, value] of Object.entries({ model, effort, reviewWorkerModel })) {
    if (value !== undefined && typeof value !== 'string') throw new Error(`${where}.${name} debe ser un string si está presente`);
  }
  for (const [name, value] of Object.entries({ models, efforts })) {
    if (value !== undefined && !isStringMap(value)) throw new Error(`${where}.${name} debe ser un objeto de tipo de tarea → string`);
  }
  if (tiers !== undefined) validateTiers(tiers, `${where}.tiers`);

  return agent as AgentDefaults;
}

// The workspace's fast and normal levels (#739): { fast?, normal? }, each
// { model?, effort? }.
function validateTiers(tiers: unknown, where: string): void {
  if (typeof tiers !== 'object' || tiers === null || Array.isArray(tiers)) throw new Error(`${where} debe ser un objeto`);
  for (const [tier, choice] of Object.entries(tiers)) {
    if (tier !== 'fast' && tier !== 'normal') throw new Error(`${where} tiene un nivel desconocido: ${tier} (válidos: fast, normal)`);
    if (typeof choice !== 'object' || choice === null || Array.isArray(choice)) throw new Error(`${where}.${tier} debe ser un objeto`);
    const { model, effort, ...rest } = choice as Record<string, unknown>;
    if (Object.keys(rest).length > 0) throw new Error(`${where}.${tier} tiene campos desconocidos: ${Object.keys(rest).join(', ')} (válidos: model, effort)`);
    for (const [name, value] of Object.entries({ model, effort })) {
      if (value !== undefined && typeof value !== 'string') throw new Error(`${where}.${tier}.${name} debe ser un string si está presente`);
    }
  }
}
