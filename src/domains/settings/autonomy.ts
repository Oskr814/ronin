import { getDb, type Db } from '@platform/db/db.js';
import { loadRepos } from '@platform/config/repos.js';
import { SCOPES, type Scope } from '@platform/agents/scope.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { listWorkspaces } from '@domains/model/workspaces.js';
import { CEILING, LEVEL_NAME, LEVELS, LevelError, levelOf, listLevels, setLevel, setTacitHours, TACIT_HOURS } from '../autonomy/levels.js';
import type { ReviewLevel } from '@domains/autonomy/types.js';
import { readinessByRepo } from '../autonomy/readiness.js';
import { repoAppPaths } from '../items/new-issue.js';
import { record, SettingsError } from './settings.js';

// Ajustes → Workspaces → <workspace> → Autonomía (#739): how much review
// each scope of each app of its repos needs. A person raises a level, never
// above its ceiling; ronin lowers it one step when someone stops a change.
// At tacit, also how many hours a change waits for someone to stop it.
// Next to each, whether Métricas says it's ready, so the choice is made
// here and the evidence is read there.

const needDb = (): Db => {
  const db = getDb();
  if (!db) throw new SettingsError('los niveles de autonomía viven en la base de datos: hace falta DATABASE_URL', { status: 409 });
  return db;
};

async function reposOf(db: Db, slug: string): Promise<string[]> {
  if (!(await workspaceBySlug(db, slug))) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });

  return (await listWorkspaces(db)).find((w) => w.slug === slug)?.repos ?? [];
}

export async function autonomyView(slug: string) {
  const db = needDb();
  const repos = await reposOf(db, slug);
  const [{ levels, byRepo }, entries] = await Promise.all([readinessByRepo(db, repos), loadRepos()]);
  const appsOf = async (repo: string) => {
    const entry = entries.find((e) => e.productRepo === repo);
    const declared = entry ? Object.keys(await repoAppPaths(entry)) : [];

    return [
      ...new Set([
        ...declared,
        ...levels.filter((l) => l.repo === repo).map((l) => l.app),
        ...byRepo.find((r) => r.repo === repo)!.readiness.map((x) => x.app),
      ]),
    ].sort();
  };

  return {
    tacitHours: TACIT_HOURS,
    repos: await Promise.all(
      repos.map(async (repo) => {
        const readiness = byRepo.find((r) => r.repo === repo)!.readiness;

        return {
          repo,
          apps: (await appsOf(repo)).map((app) => ({
            app,
            scopes: SCOPES.map((scope) => {
              const row = levels.find((l) => l.repo === repo && l.app === app && l.scope === scope);
              const ready = readiness.find((x) => x.app === app && x.scope === scope);

              return {
                scope,
                level: row?.level ?? 'review',
                ceiling: CEILING[scope],
                tacitHours: row?.tacitHours ?? TACIT_HOURS.default,
                ...(row ? { since: row.since, by: row.by, ...(row.why ? { why: row.why } : {}) } : {}),
                cases: ready?.cases ?? 0,
                ready: ready?.ready ?? false,
              };
            }),
          })),
        };
      }),
    ),
  };
}

export async function setAutonomyLevel(login: string, slug: string, body: Record<string, unknown>) {
  const db = needDb();
  const { repo, app, scope, level, tacitHours } = body;
  if (typeof repo !== 'string' || !(await reposOf(db, slug)).includes(repo))
    throw new SettingsError(`no hay un repositorio ${String(repo)} en ${slug}`, { status: 404 });
  if (typeof app !== 'string' || !app.trim()) throw new SettingsError('falta la aplicación');
  if (!SCOPES.includes(scope as Scope)) throw new SettingsError('scope: A1, A2, A3 o A4');
  const at = { repo, app, scope: scope as Scope };

  // Only the tacit window: the level stays as it is.
  if (tacitHours !== undefined) {
    const before = (await listLevels(db, [repo])).find((l) => l.app === app && l.scope === scope)?.tacitHours ?? TACIT_HOURS.default;
    await asSettings(() => setTacitHours(db, at, tacitHours as number));
    if (before !== tacitHours)
      await record({ login, what: `Autonomía · ${repo} · ${app} · ${scope} · espera`, from: hours(before), to: hours(tacitHours as number) });

    return autonomyView(slug);
  }

  if (!LEVELS.includes(level as ReviewLevel)) throw new SettingsError('level: review, shadow, tacit o free');
  const before = await levelOf(db, at);
  await asSettings(() => setLevel(db, { ...at, level: level as ReviewLevel, by: login }));
  if (before !== level)
    await record({ login, what: `Autonomía · ${repo} · ${app} · ${scope}`, from: LEVEL_NAME[before], to: LEVEL_NAME[level as ReviewLevel] });

  return autonomyView(slug);
}

const hours = (n: number) => (n === 1 ? '1 hora' : `${n} horas`);

async function asSettings(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (error instanceof LevelError) throw new SettingsError(error.message);
    throw error;
  }
}
