import { join, matchesGlob } from 'node:path';
import { host } from '@platform/host/host.js';
import { config } from '@platform/config/config.js';
import { currentRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { parseAgentBlock } from '@platform/agents/agent-setup/manifest.js';
import type { AppDefinition, AppSnapshot, AppStep, LoginStep, Viewport, TemplateContext } from './types.js';

// The app manifest: how to bring each of a product repo's apps up in a
// worktree so ronin can use it — see docs/DESIGN.md §11.2. ronin keeps it
// (#925, the repo's `appManifest`): it matters to ronin, not to the repo's
// team, so ronin's agent writes it and repairs it when a preview fails to
// come up (previews/preview/repair.ts), and a person can still edit it in
// Ajustes. The same for every branch.
//
// A ronin.app.json at the root of the repo is only where it starts from:
// used while ronin has none, and taken in as ronin's own the first time a
// preview reads it from the base branch. Once ronin has one, the repo's
// file isn't read. The two are never mixed. Whatever its source, its
// commands run on this host, so it is never read from a checkout an agent
// can write for something ronin runs as itself (§7.3, confine.ts).
export const APP_MANIFEST_FILE = 'ronin.app.json';

const MANIFEST_MAX_BUFFER = 10 * 1024 * 1024;

// A manifest's text and where it came from: the repo's file, or ronin's.
export interface ManifestText {
  raw: string;
  from: 'repo' | 'ronin';
}

// The one ronin keeps for the repo (#925): the entry's, or the active repo's.
export function storedManifest(entry?: RepoEntry | null): ManifestText | null {
  const text = (entry === undefined ? currentRepo() : entry)?.appManifest?.text;

  return text ? { raw: text, from: 'ronin' } : null;
}

// ronin's; while it has none, the repo's at `ref`, from its shared
// checkout by commit (never the agent's).
export async function manifestAt(ref: string, given?: RepoEntry | null): Promise<ManifestText | null> {
  const entry = given === undefined ? currentRepo() : given;
  if (!entry) return null;

  const stored = storedManifest(entry);
  if (stored) return stored;

  const raw = await host()
    .exec('git', ['show', `${ref}:${APP_MANIFEST_FILE}`], { cwd: entry.productRepoPath, maxBuffer: MANIFEST_MAX_BUFFER })
    .then(
      ({ stdout }) => stdout,
      () => null,
    );

  return raw !== null ? { raw, from: 'repo' } : null;
}

// ronin's; while it has none, the one in a checkout (a worktree, the
// root's clone).
export async function manifestIn(dir: string, entry?: RepoEntry | null): Promise<ManifestText | null> {
  const stored = storedManifest(entry);
  if (stored) return stored;

  const raw = await host()
    .fs.readFile(join(dir, APP_MANIFEST_FILE), 'utf8')
    .catch(() => null);

  return raw !== null ? { raw, from: 'repo' } : null;
}

export interface AppManifest {
  apps: Record<string, AppDefinition>;
}

export const DEFAULT_VIEWPORTS: AppDefinition['viewports'] = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844, isMobile: true },
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${where} falta o no es un string`);
  return value;
}

function optStr(value: unknown, where: string): string | undefined {
  return value === undefined ? undefined : str(value, where);
}

function optNumber(value: unknown, where: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !(value > 0)) throw new Error(`${where} debe ser un número positivo`);
  return value;
}

function optEnv(value: unknown, where: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value) || Object.values(value).some((v) => typeof v !== 'string')) {
    throw new Error(`${where} debe ser un objeto de strings`);
  }
  return value as Record<string, string>;
}

function optGlobs(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${where} debe ser una lista no vacía de globs`);
  return value.map((g, i) => str(g, `${where}[${i}]`));
}

// Only set when the manifest has it, so a step without it compares equal to
// one written before rerunOn existed.
function withRerunOn<T extends AppStep>(step: T, raw: Record<string, unknown>, where: string): T {
  const rerunOn = optGlobs(raw.rerunOn, `${where}.rerunOn`);
  return rerunOn ? { ...step, rerunOn } : step;
}

function parseStep(raw: unknown, where: string): AppStep {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  if ('compose' in raw) {
    if (raw.compose !== 'up') throw new Error(`${where}.compose solo admite "up"`);
    return withRerunOn({ compose: 'up' }, raw, where);
  }
  if ('run' in raw) {
    return withRerunOn(
      {
        run: str(raw.run, `${where}.run`),
        name: optStr(raw.name, `${where}.name`),
        cwd: optStr(raw.cwd, `${where}.cwd`),
        env: optEnv(raw.env, `${where}.env`),
        timeoutSeconds: optNumber(raw.timeoutSeconds, `${where}.timeoutSeconds`),
      },
      raw,
      where,
    );
  }
  if ('start' in raw) {
    return withRerunOn(
      {
        start: str(raw.start, `${where}.start`),
        name: str(raw.name, `${where}.name`),
        cwd: optStr(raw.cwd, `${where}.cwd`),
        env: optEnv(raw.env, `${where}.env`),
      },
      raw,
      where,
    );
  }
  if ('wait' in raw) {
    return withRerunOn(
      {
        wait: str(raw.wait, `${where}.wait`),
        name: optStr(raw.name, `${where}.name`),
        timeoutSeconds: optNumber(raw.timeoutSeconds, `${where}.timeoutSeconds`),
      },
      raw,
      where,
    );
  }
  throw new Error(`${where} no es un paso conocido (compose, run, start o wait)`);
}

// A step's `name`, which `snapshot.after` refers to.
export function stepName(step: AppStep): string | undefined {
  return 'compose' in step ? undefined : step.name;
}

// A compose service's name, as `docker compose` accepts it: nothing a
// shell would read.
const SERVICE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

function parseSnapshot(raw: unknown, steps: AppStep[], where: string): AppSnapshot {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);

  const after = str(raw.after, `${where}.after`);
  if (!Array.isArray(raw.services) || raw.services.length === 0) throw new Error(`${where}.services debe ser una lista no vacía`);
  const services = raw.services.map((s, i) => str(s, `${where}.services[${i}]`));
  const bad = services.find((s) => !SERVICE_RE.test(s));
  if (bad) throw new Error(`${where}.services: "${bad}" no es un nombre de servicio de compose`);

  const compose = steps.findIndex((s) => 'compose' in s);
  const index = steps.findIndex((s) => stepName(s) === after);
  if (index < 0) throw new Error(`${where}.after: no hay un paso con name "${after}"`);
  if (compose < 0 || index < compose) throw new Error(`${where}.after: el paso "${after}" tiene que ir después del paso "compose"`);

  return { after, services };
}

function parseLoginStep(raw: unknown, where: string): LoginStep {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  if ('goto' in raw) return { goto: str(raw.goto, `${where}.goto`) };
  if ('click' in raw) return { click: str(raw.click, `${where}.click`) };
  if ('fill' in raw) return { fill: str(raw.fill, `${where}.fill`), value: str(raw.value, `${where}.value`) };
  if ('waitForUrl' in raw) return { waitForUrl: str(raw.waitForUrl, `${where}.waitForUrl`) };
  if ('waitFor' in raw) return { waitFor: str(raw.waitFor, `${where}.waitFor`) };
  throw new Error(`${where} no es un paso de login conocido (goto, click, fill, waitForUrl o waitFor)`);
}

function parseViewport(raw: unknown, fallback: Viewport, where: string): Viewport {
  if (raw === undefined) return fallback;
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  return {
    width: optNumber(raw.width, `${where}.width`) ?? fallback.width,
    height: optNumber(raw.height, `${where}.height`) ?? fallback.height,
    isMobile: typeof raw.isMobile === 'boolean' ? raw.isMobile : fallback.isMobile,
  };
}

function parseComposeEnv(raw: unknown, where: string): Record<string, Record<string, string>> | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);

  return Object.fromEntries(
    Object.entries(raw).map(([service, env]) => {
      if (!SERVICE_RE.test(service)) throw new Error(`${where}: "${service}" no es un nombre de servicio de compose`);

      return [service, optEnv(env, `${where}.${service}`) ?? {}];
    }),
  );
}

function parseApp(raw: unknown, where: string): AppDefinition {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  let compose: AppDefinition['compose'];
  if (raw.compose !== undefined) {
    if (!isObject(raw.compose) || !Array.isArray(raw.compose.files) || raw.compose.files.length === 0) {
      throw new Error(`${where}.compose.files debe ser una lista no vacía`);
    }
    const env = parseComposeEnv(raw.compose.env, `${where}.compose.env`);
    compose = { files: raw.compose.files.map((f, i) => str(f, `${where}.compose.files[${i}]`)), ...(env ? { env } : {}) };
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new Error(`${where}.steps debe ser una lista no vacía`);
  const steps = raw.steps.map((s, i) => parseStep(s, `${where}.steps[${i}]`));
  if (steps.some((s) => 'compose' in s) && !compose) throw new Error(`${where}: hay un paso "compose" pero falta compose.files`);
  const starts = steps.flatMap((s) => ('start' in s ? [s.name] : []));
  if (new Set(starts).size !== starts.length) throw new Error(`${where}: dos pasos "start" con el mismo name`);

  if (!Array.isArray(raw.users) || raw.users.length === 0) throw new Error(`${where}.users debe ser una lista no vacía`);
  const users = raw.users.map((u, i) => {
    if (!isObject(u)) throw new Error(`${where}.users[${i}] no es un objeto`);
    return {
      role: str(u.role, `${where}.users[${i}].role`),
      username: str(u.username, `${where}.users[${i}].username`),
      password: str(u.password, `${where}.users[${i}].password`),
      notes: optStr(u.notes, `${where}.users[${i}].notes`),
    };
  });
  if (!Array.isArray(raw.login) || raw.login.length === 0) throw new Error(`${where}.login debe ser una lista no vacía`);

  let seedPaths: string[] | undefined;
  if (raw.seedPaths !== undefined) {
    if (!Array.isArray(raw.seedPaths) || raw.seedPaths.length === 0) throw new Error(`${where}.seedPaths debe ser una lista no vacía`);
    seedPaths = raw.seedPaths.map((p, i) => str(p, `${where}.seedPaths[${i}]`));
  }

  const snapshot = raw.snapshot === undefined ? undefined : parseSnapshot(raw.snapshot, steps, `${where}.snapshot`);

  const viewports = isObject(raw.viewports) ? raw.viewports : {};
  return {
    path: str(raw.path, `${where}.path`),
    compose,
    steps,
    baseUrl: str(raw.baseUrl, `${where}.baseUrl`),
    homePath: optStr(raw.homePath, `${where}.homePath`),
    users,
    login: raw.login.map((s, i) => parseLoginStep(s, `${where}.login[${i}]`)),
    viewports: {
      desktop: parseViewport(viewports.desktop, DEFAULT_VIEWPORTS.desktop, `${where}.viewports.desktop`),
      mobile: parseViewport(viewports.mobile, DEFAULT_VIEWPORTS.mobile, `${where}.viewports.mobile`),
    },
    ...(seedPaths ? { seedPaths } : {}),
    ...(snapshot ? { snapshot } : {}),
  };
}

export function parseAppManifest(raw: string): AppManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${APP_MANIFEST_FILE} no es JSON válido: ${(error as Error).message}`);
  }
  if (!isObject(parsed)) throw new Error(`${APP_MANIFEST_FILE} debe ser un objeto`);
  // `agent` (#1044): how to prepare the repo for the agent's runs, which
  // platform/agents/agent-setup reads. A repo may have it and no app.
  const agent = parseAgentBlock(parsed.agent, `${APP_MANIFEST_FILE}.agent`);
  const onlyAgent = agent?.setup !== undefined && parsed.apps === undefined;
  if (!onlyAgent && (!isObject(parsed.apps) || Object.keys(parsed.apps).length === 0)) {
    throw new Error(`${APP_MANIFEST_FILE} debe tener \`apps\` con al menos una aplicación`);
  }
  const apps: Record<string, AppDefinition> = {};
  for (const [name, app] of Object.entries(isObject(parsed.apps) ? parsed.apps : {})) apps[name] = parseApp(app, `${APP_MANIFEST_FILE}.apps.${name}`);
  return { apps };
}

// Which steps a running app has to go through again after its checkout
// moved and `changedFiles` (repo paths) changed: those whose `rerunOn`
// matches one of them, in the manifest's order. Null when no step of the
// app declares `rerunOn` at all — a manifest that hasn't adopted it can't
// say what's safe to skip, so the caller brings the app up from scratch.
// An empty list means nothing has to run: the dev servers reload the rest.
// The apps whose folder has a file the PR changes. An app at the repo's root
// would have them all, so it doesn't count.
export function appsTouched(apps: Record<string, { path: string }>, changed: string[]): string[] {
  return Object.entries(apps)
    .filter(([, app]) => {
      const folder = app.path.replace(/^\.\/?/, '').replace(/\/+$/, '');
      return folder !== '' && changed.some((file) => file.startsWith(`${folder}/`));
    })
    .map(([name]) => name);
}

export function stepsToRerun(app: Pick<AppDefinition, 'steps'>, changedFiles: string[]): AppStep[] | null {
  if (!app.steps.some((step) => step.rerunOn)) return null;
  return app.steps.filter((step) => step.rerunOn?.some((glob) => changedFiles.some((file) => matchesGlob(file, glob))));
}

// `manifest`: the manifest's text, when the caller read it from somewhere
// other than the checkout (a preview, from the PR's base — see preview.ts).
export async function loadAppDefinition(checkoutDir: string, appName: string, manifest?: string): Promise<AppDefinition> {
  const raw = manifest ?? (await manifestIn(checkoutDir))?.raw;
  if (raw === undefined)
    throw new Error(
      `ronin no guarda un manifiesto de aplicaciones para este repositorio, ni hay un ${APP_MANIFEST_FILE} en ${checkoutDir} — ver docs/DESIGN.md §11.2`,
    );

  const app = parseAppManifest(raw).apps[appName];
  if (!app) throw new Error(`${APP_MANIFEST_FILE} no define la aplicación "${appName}"`);
  return app;
}

const TEMPLATE_RE = /\{\{\s*([\w.-]+)\s*\}\}/g;

function templateKeys(template: string): string[] {
  return [...template.matchAll(TEMPLATE_RE)].map((m) => m[1]);
}

// Whether a step uses the app's compose stack (`{{compose}}`): Docker,
// which only ronin has.
export function usesCompose(template: string): boolean {
  return templateKeys(template).includes('compose');
}

// Names of the `{{port.<name>}}` (and `{{public.port.<name>}}`,
// `{{local.port.<name>}}`) a template uses, so the caller can reserve those
// ports before rendering it.
export function namedPortsIn(template: string): string[] {
  return templateKeys(template).flatMap((key) => {
    const bare = key.replace(/^(public|local)\./, '');
    return bare.startsWith('port.') ? [bare.slice(5)] : [];
  });
}

function portOf(key: string[], ctx: TemplateContext): number | undefined {
  const [head, ...rest] = key;
  if (head === 'port' && rest.length === 1) return ctx.port[rest[0]];
  if (head === 'ports' && rest.length === 2) return ctx.ports[rest[0]]?.[rest[1]];
  return undefined;
}

export function publicUrl(port: number, ctx: Pick<TemplateContext, 'publicHost' | 'publicScheme' | 'publicPorts'>): string {
  return ctx.publicHost ? `${ctx.publicScheme ?? 'https'}://${ctx.publicHost}:${ctx.publicPorts?.[String(port)] ?? port}` : `http://127.0.0.1:${port}`;
}

// The ports a template exposes through `{{public.…}}` — what a preview has
// to publish on the tailnet for the app to work from another machine.
export function publicPortsIn(template: string, ctx: TemplateContext): number[] {
  return templateKeys(template).flatMap((key) => {
    const [head, ...rest] = key.split('.');
    if (head !== 'public') return [];
    const port = portOf(rest, ctx);
    return port === undefined ? [] : [port];
  });
}

// A loopback URL to one of the app's ports, written as a template:
// `http://127.0.0.1:{{ports.web.80}}`, `http://localhost:{{port.api}}`.
const LOOPBACK_URL_RE = /https?:\/\/(?:127\.0\.0\.1|localhost):\{\{\s*(ports?\.[\w.-]+)\s*\}\}/g;

// What a preview does to the env of a `start` step: a loopback URL there is
// one the process hands to a browser (an SPA's API URL), and a browser on
// another machine can't reach this host's 127.0.0.1 — so it becomes the
// port's public URL, without the manifest having to say so. Only `start`
// env: `run`/`wait` steps talk to the app from this host, before anything is
// published.
export function publicizeTemplate(template: string): string {
  return template.replace(LOOPBACK_URL_RE, (_, key: string) => `{{public.${key}}}`);
}

// The app's `compose.env`, as its templates are rendered: a loopback URL in
// it is the browser's too. For a container, its own 127.0.0.1 has none of
// the app's ports.
export function composeEnvTemplates(app: Pick<AppDefinition, 'compose'>): Record<string, Record<string, string>> {
  return Object.fromEntries(
    Object.entries(app.compose?.env ?? {}).map(([service, env]) => [
      service,
      Object.fromEntries(Object.entries(env).map(([name, value]) => [name, publicizeTemplate(value)])),
    ]),
  );
}

export function renderTemplate(template: string, ctx: TemplateContext): string {
  return template.replace(TEMPLATE_RE, (_, key: string) => {
    const [head, ...rest] = key.split('.');
    let value: unknown;
    if (head === 'compose' && rest.length === 0) value = ctx.compose;
    else if (head === 'dir' && rest.length === 0) value = ctx.dir;
    else if (head === 'publicHost' && rest.length === 0) value = ctx.publicHost ?? '127.0.0.1';
    else if (head === 'public') {
      const port = portOf(rest, ctx);
      value = port === undefined ? undefined : publicUrl(port, ctx);
    } else if (head === 'local') value = portOf(rest, ctx);
    else value = portOf([head, ...rest], ctx);
    if (value === undefined) throw new Error(`variable de plantilla desconocida: {{${key}}}`);
    return String(value);
  });
}

// The repo's own ronin.app.json: the one on the base branch ronin works
// from (the checkout can be on any branch), or the checkout's if git can't
// say. Null if the repo has none. Only a starting point: ronin's wins.
export async function repoOwnManifest(entry: RepoEntry): Promise<string | null> {
  const base = entry.worktreeBaseRef ?? config.worktreeBaseRef;

  return host()
    .exec('git', ['show', `${base}:${APP_MANIFEST_FILE}`], { cwd: entry.productRepoPath, maxBuffer: MANIFEST_MAX_BUFFER })
    .then(
      ({ stdout }) => stdout,
      () => host().fs.readFile(join(entry.productRepoPath, APP_MANIFEST_FILE), 'utf8'),
    )
    .catch(() => null);
}

// The manifest the repo's apps come from: ronin's (#925), or, while it has
// none, the repo's own.
export async function repoManifest(entry: RepoEntry): Promise<ManifestText | null> {
  const stored = storedManifest(entry);
  if (stored) return stored;

  const own = await repoOwnManifest(entry);

  return own !== null ? { raw: own, from: 'repo' } : null;
}

// The apps of the repo's manifest, each with its folder. None if there's
// no manifest.
export async function repoAppPaths(entry: RepoEntry): Promise<Record<string, string>> {
  const manifest = await repoManifest(entry);
  if (!manifest) return {};

  try {
    return Object.fromEntries(Object.entries(parseAppManifest(manifest.raw).apps).map(([name, app]) => [name, app.path]));
  } catch {
    return {};
  }
}

// Their names, for /spike, /spec, /prototype and /preview.
export async function repoApps(entry: RepoEntry): Promise<string[]> {
  return Object.keys(await repoAppPaths(entry));
}
