import { createHash } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { stepName, usesCompose } from '@domains/runtime/manifest.js';
import { seedEntries, type TreeEntry } from '@domains/runtime/seed-files.js';
import type { AppDefinition, AppState, AppStep } from '@domains/runtime/types.js';
import { appEnv } from './env.js';
import { composeArgs } from './state.js';

// The data a preview starts from (the manifest's `snapshot`, docs/DESIGN.md
// §12): the first preview with a given key seeds as always and, once the
// step `after` succeeds, ronin copies the volumes of the `services` into
// volumes of its own; every later preview with the same key copies them
// into its stack before starting it, and skips the steps that only load
// data. The key is what defines that data: the app's manifest, the files of
// its seeds at the checkout's commit and the image of each service.
//
// Everything happens inside the Docker daemon (a dind in the image, which
// sees none of ronin's files): a volume is copied to another with the
// service's own image, so nothing is mounted from the host and nothing is
// pulled. Saving never fails the preview: a copy that doesn't work is
// logged, and the next preview seeds again.

const LABEL = 'ronin.snapshot';
const KEY_LABEL = 'ronin.snapshot.key';
const SERVICE_LABEL = 'ronin.snapshot.service';
const DESTINATION_LABEL = 'ronin.snapshot.destination';
const CREATED_LABEL = 'ronin.snapshot.created';
const COMPLETE_LABEL = 'ronin.snapshot.complete';

// The copies kept per repo and app: the newest ones, the rest go.
export const SNAPSHOTS_KEPT = 2;

// A copy that never finished (ronin stopped halfway) goes after this long:
// one saving now is younger.
const UNFINISHED_MS = 60 * 60_000;

export interface SnapshotVolume {
  name: string;
  // <repo-slug>-<app>: whose copy it is.
  of: string;
  key: string;
  service?: string;
  destination?: string;
  created: string;
  // The marker that the copy is whole, written last.
  complete: boolean;
}

interface ServiceContainer {
  service: string;
  id: string;
  image: string;
  // Its volumes (named or anonymous), by where they're mounted.
  mounts: Array<{ name: string; destination: string }>;
}

export interface SnapshotRun {
  appName: string;
  dir: string;
  state: AppState;
  logFile: string;
  // The commit the checkout is at.
  sha: string;
}

// What appUp calls around each step: `before` says whether to skip it.
export interface SnapshotHooks {
  before(step: AppStep): Promise<boolean>;
  after(step: AppStep): Promise<void>;
}

const docker = (args: string[], cwd?: string) => host().exec('docker', args, { env: appEnv(), maxBuffer: 16 * 1024 * 1024, ...(cwd ? { cwd } : {}) });

export function snapshotOf(appName: string): string {
  return `${activeRepo().productRepo}-${appName}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

export function snapshotKey(app: AppDefinition, seeds: TreeEntry[], images: Record<string, string>): string {
  const hash = createHash('sha256');
  hash.update(`${JSON.stringify(app)}\n`);
  for (const e of [...seeds].sort((a, b) => a.path.localeCompare(b.path))) hash.update(`${e.blob} ${e.path}\n`);
  for (const service of Object.keys(images).sort()) hash.update(`${service} ${images[service]}\n`);

  return hash.digest('hex');
}

// The steps a stack restored from a copy doesn't run: those that load data
// into it — the ones that use {{compose}} after the compose step, up to
// `after`. Installs, builds, waits and dev servers run as always.
export function snapshotSkips(app: Pick<AppDefinition, 'steps' | 'snapshot'>): AppStep[] {
  if (!app.snapshot) return [];

  const compose = app.steps.findIndex((s) => 'compose' in s);
  const after = app.steps.findIndex((s) => stepName(s) === app.snapshot?.after);
  if (compose < 0 || after < compose) return [];

  return app.steps.slice(compose + 1, after + 1).filter((s) => 'run' in s && usesCompose(s.run));
}

// ronin's copies, of one repo and app or all.
export async function snapshotVolumes(of?: string): Promise<SnapshotVolume[]> {
  const { stdout } = await docker(['volume', 'ls', '-q', '--filter', `label=${of ? `${LABEL}=${of}` : LABEL}`]);
  const names = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (names.length === 0) return [];

  const inspected = JSON.parse((await docker(['volume', 'inspect', ...names])).stdout) as Array<{ Name: string; Labels?: Record<string, string> | null }>;

  return inspected.map(({ Name, Labels }) => {
    const labels = Labels ?? {};

    return {
      name: Name,
      of: labels[LABEL] ?? '',
      key: labels[KEY_LABEL] ?? '',
      ...(labels[SERVICE_LABEL] ? { service: labels[SERVICE_LABEL] } : {}),
      ...(labels[DESTINATION_LABEL] ? { destination: labels[DESTINATION_LABEL] } : {}),
      created: labels[CREATED_LABEL] ?? '',
      complete: labels[COMPLETE_LABEL] === '1',
    };
  });
}

// The container of each service, as compose created it: its image and its
// volumes. Bind mounts are the checkout's, not data.
async function serviceContainers(run: SnapshotRun, services: string[]): Promise<ServiceContainer[]> {
  const containers: ServiceContainer[] = [];
  for (const service of services) {
    const { stdout } = await docker([...composeArgs(run.state), 'ps', '-a', '-q', service], run.dir);
    const ids = stdout.split('\n').filter((line) => line.trim());
    if (ids.length !== 1) throw new Error(`el servicio ${service} tiene ${ids.length} contenedores, no uno`);

    const id = ids[0].trim();
    const [inspected] = JSON.parse((await docker(['inspect', id])).stdout) as Array<{
      Image: string;
      Mounts?: Array<{ Type: string; Name?: string; Destination: string }>;
    }>;
    const mounts = (inspected.Mounts ?? [])
      .filter((m) => m.Type === 'volume' && m.Name)
      .map((m) => ({ name: m.Name as string, destination: m.Destination }))
      .sort((a, b) => a.destination.localeCompare(b.destination));
    containers.push({ service, id, image: inspected.Image, mounts });
  }

  return containers;
}

// One volume into another, with the image of the service it belongs to: as
// root, so the files keep their owners; without network.
async function copyVolume(from: string, to: string, image: string): Promise<void> {
  await docker(['run', '--rm', '--network', 'none', '-u', '0', '--entrypoint', 'cp', '-v', `${from}:/from`, '-v', `${to}:/to`, image, '-a', '/from/.', '/to/']);
}

async function seedFiles(sha: string, seedPaths?: string[]): Promise<TreeEntry[]> {
  const { stdout } = await host().exec('git', ['ls-tree', '-r', '--full-tree', sha], { cwd: activeRepo().productRepoPath, maxBuffer: 64 * 1024 * 1024 });

  return seedEntries(stdout, seedPaths);
}

// Before the compose step: the snapshotted services' containers, created
// and not started, give the key; with a whole copy for it, it goes into
// their volumes. Null key when it couldn't be known (nothing is saved).
async function restore(app: AppDefinition, run: SnapshotRun, services: string[]): Promise<{ key: string | null; restored: boolean }> {
  const of = snapshotOf(run.appName);
  let key: string;
  let containers: ServiceContainer[];
  let copy: SnapshotVolume[];
  try {
    const args = [...composeArgs(run.state), 'create', '--build', ...services];
    await host().runLogged(`docker ${args.join(' ')}`, { cwd: run.dir, env: appEnv(), logFile: run.logFile, timeoutMs: 20 * 60_000 });
    containers = await serviceContainers(run, services);
    key = snapshotKey(app, await seedFiles(run.sha, app.seedPaths), Object.fromEntries(containers.map((c) => [c.service, c.image])));
    copy = (await snapshotVolumes(of)).filter((v) => v.key === key);
  } catch (error) {
    log.error(`aplicación ${run.appName}: no se pudo saber si hay una copia de sus datos, se cargan desde cero`, error);
    return { key: null, restored: false };
  }

  if (!copy.some((v) => v.complete)) {
    log.info(`aplicación ${run.appName}: sin copia de sus datos (${key.slice(0, 12)}), se cargan desde cero`);
    return { key, restored: false };
  }

  try {
    for (const container of containers) {
      const volumes = copy.filter((v) => !v.complete && v.service === container.service);
      const wanted = container.mounts.map((m) => m.destination).join('\n');
      const saved = volumes
        .map((v) => v.destination)
        .sort()
        .join('\n');
      if (wanted !== saved) throw new Error(`los volúmenes de ${container.service} no son los de la copia`);

      for (const mount of container.mounts) {
        const from = volumes.find((v) => v.destination === mount.destination) as SnapshotVolume;
        await copyVolume(from.name, mount.name, container.image);
      }
    }
    log.info(`aplicación ${run.appName}: datos desde la copia ${key.slice(0, 12)}`);

    return { key, restored: true };
  } catch (error) {
    // Nothing has started yet: the stack goes whole, and comes up empty.
    log.error(`aplicación ${run.appName}: no se pudo restaurar la copia de sus datos, se cargan desde cero`, error);
    await docker([...composeArgs(run.state), 'down', '--volumes', '--remove-orphans'], run.dir).catch((e) =>
      log.error(`aplicación ${run.appName}: 'docker compose down' falló`, e),
    );

    return { key: null, restored: false };
  }
}

// After the step `after`: the services stop, each of their volumes is
// copied into one of ronin's, then a marker says the copy is whole, and
// they start again. A copy of the key already there (another preview
// saving it now) is left alone.
async function save(app: AppDefinition, run: SnapshotRun, services: string[], key: string): Promise<void> {
  const of = snapshotOf(run.appName);
  const prefix = `ronin-snap-${of}-${key.slice(0, 12)}`;
  const created: string[] = [];
  const args = composeArgs(run.state);
  let stopped = false;
  try {
    if ((await snapshotVolumes(of)).some((v) => v.key === key)) return;

    const containers = await serviceContainers(run, services);
    if (containers.every((c) => c.mounts.length === 0)) {
      log.info(`aplicación ${run.appName}: ${services.join(', ')} no tienen volúmenes, no hay datos que copiar`);
      return;
    }

    await docker([...args, 'stop', ...services], run.dir);
    stopped = true;
    const at = new Date().toISOString();
    const labels = (extra: Record<string, string>) =>
      Object.entries({ [LABEL]: of, [KEY_LABEL]: key, [CREATED_LABEL]: at, ...extra }).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
    for (const container of containers) {
      for (const [i, mount] of container.mounts.entries()) {
        const name = `${prefix}-${container.service}-${i}`;
        await docker(['volume', 'create', ...labels({ [SERVICE_LABEL]: container.service, [DESTINATION_LABEL]: mount.destination }), name]);
        created.push(name);
        await copyVolume(mount.name, name, container.image);
      }
    }
    await docker(['volume', 'create', ...labels({ [COMPLETE_LABEL]: '1' }), `${prefix}-ok`]);
    log.info(`aplicación ${run.appName}: copia de sus datos guardada (${key.slice(0, 12)})`);
  } catch (error) {
    log.error(`aplicación ${run.appName}: no se pudo guardar la copia de sus datos`, error);
    for (const name of created) await docker(['volume', 'rm', name]).catch(() => undefined);
  } finally {
    // Without them the app doesn't work: this one does fail the preview.
    if (stopped) await docker([...args, 'up', '-d', '--wait', '--no-deps', '--no-recreate', '--no-build', '--wait-timeout', '300', ...services], run.dir);
  }

  await pruneSnapshots(of).catch((error) => log.error(`aplicación ${run.appName}: no se pudieron borrar las copias viejas de sus datos`, error));
}

// Keeps the SNAPSHOTS_KEPT newest whole copies of each repo and app (or of
// `of`), and removes the rest, and those left unfinished. Returns how many
// copies went.
export async function pruneSnapshots(of?: string, now = Date.now()): Promise<number> {
  const byKey = new Map<string, SnapshotVolume[]>();
  for (const volume of await snapshotVolumes(of)) byKey.set(`${volume.of} ${volume.key}`, [...(byKey.get(`${volume.of} ${volume.key}`) ?? []), volume]);

  const whole = [...byKey.values()].filter((volumes) => volumes.some((v) => v.complete));
  const kept = new Set<string>();
  for (const owner of new Set(whole.map((volumes) => volumes[0].of))) {
    whole
      .filter((volumes) => volumes[0].of === owner)
      .sort((a, b) => b[0].created.localeCompare(a[0].created))
      .slice(0, SNAPSHOTS_KEPT)
      .forEach((volumes) => kept.add(`${owner} ${volumes[0].key}`));
  }

  let removed = 0;
  for (const [id, volumes] of byKey) {
    const unfinished = !volumes.some((v) => v.complete);
    const old = !volumes[0].created || now - Date.parse(volumes[0].created) > UNFINISHED_MS;
    if (kept.has(id) || (unfinished && !old)) continue;

    // The marker first: a copy without it is never restored.
    const ordered = [...volumes].sort((a, b) => Number(b.complete) - Number(a.complete));
    for (const volume of ordered) await docker(['volume', 'rm', volume.name]).catch((error) => log.error(`no se pudo borrar el volumen ${volume.name}`, error));
    removed++;
  }

  return removed;
}

// The hooks for appUp, when the app's manifest has `snapshot` and a compose
// stack, and the caller gave the commit.
export function appSnapshot(app: AppDefinition, run: SnapshotRun): SnapshotHooks | null {
  const spec = app.snapshot;
  if (!spec || !app.compose) return null;

  const skips = snapshotSkips(app);
  const after = app.steps.find((s) => stepName(s) === spec.after);
  let key: string | null = null;
  let restored = false;

  return {
    async before(step) {
      if ('compose' in step) {
        ({ key, restored } = await restore(app, run, spec.services));
        return false;
      }

      if (!restored || !skips.includes(step)) return false;

      log.info(`aplicación ${run.appName}: ${stepName(step) ?? ('run' in step ? step.run : '')} no corre, los datos vienen de la copia`);
      return true;
    },
    async after(step) {
      if (step !== after || restored || !key) return;

      await save(app, run, spec.services, key);
    },
  };
}
