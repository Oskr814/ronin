import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { MAX_REPO_CONCURRENCY, validateRepos } from '@platform/config/repos.js';
import { linearKey, teamPlanning } from '@platform/linear/linear-api.js';
import { getDb } from '@platform/db/db.js';
import { SettingsError, record } from './settings.js';
import { parseAppManifest, repoApps, repoOwnManifest } from '@domains/runtime/manifest.js';
import { patternProblem } from '@platform/git/tag-pattern.js';
import { EFFORTS, MODELS } from '@platform/config/settings.js';
import { repoAccount } from '@platform/agents/repo-agent.js';
import type { ModelChoices } from '@platform/agents/agent-models.js';
import { accountModelChoices } from './agent-models.js';

// Ajustes → Repos (#174, stage 5), admins only:
//   GET  /api/settings/repos                  each repo, with what can be changed from here
//   POST /api/settings/repos/<owner>/<repo>   one change: { baseRef } | { portalName } | { app: { id, portal?, name?, description?, explore?, nightly?, project? } }
//                                            | { linear } | { deploy: { on?, prerelease?, selective?, auto? } } | { agent: { model?, effort? } } | { autoMerge } | { mergeAsAdmin } | { knowledgeCode } | { concurrency } | { notifyTo }
//                                            | { appManifest: text | null }   the ronin.app.json ronin keeps for the repo (#925)
//
// Each repo's entry lives in the database (#662), in its project: what
// changes here is written there, checked with the same rules that read it
// (validateRepos). Adding or removing a repo is in Ajustes → Workspaces
// (workspaces/manage.ts).

const LINEAR_TTL_MS = 10 * 60_000;

type Raw = Record<string, unknown> & { productRepo: string };

// The env vars that hold a Linear key, by name only: the key never leaves .env.
const linearKeyNames = () =>
  Object.keys(process.env)
    .filter((name) => /^LINEAR_API_KEY_[A-Z0-9_]+$/.test(name) && process.env[name])
    .sort();

const projectsCache = new Map<string, { at: number; names: string[] }>();
async function linearProjects(entry: RepoEntry, now = Date.now()): Promise<string[]> {
  const key = linearKey(entry);
  if (!key) return [];
  const cached = projectsCache.get(entry.productRepo);
  if (cached && now - cached.at < LINEAR_TTL_MS) return cached.names;
  const names = await teamPlanning(entry, key).then(
    (p) => (p?.projects ?? []).map((x) => x.name),
    (error) => {
      log.error(`repositorios: no se pudieron leer los proyectos de Linear de ${entry.productRepo}`, error);
      return cached?.names ?? [];
    },
  );
  projectsCache.set(entry.productRepo, { at: now, names });
  return names;
}

export async function reposView(entries: RepoEntry[]): Promise<unknown> {
  return {
    linearKeys: linearKeyNames(),
    models: MODELS,
    efforts: EFFORTS,
    defaults: { baseRef: config.worktreeBaseRef, model: config.agentModel, effort: config.agentEffort, concurrency: config.tickConcurrency },
    maxConcurrency: MAX_REPO_CONCURRENCY,
    repos: await Promise.all(
      entries.map(async (entry) => {
        const [manifest, own] = await Promise.all([repoApps(entry), repoOwnManifest(entry)]);
        const ids = [...new Set([...manifest, ...Object.keys(entry.portal?.apps ?? {}), ...(entry.explore ?? [])])];
        return {
          repo: entry.productRepo,
          productRepoPath: entry.productRepoPath,
          ...(entry.claudeConfigDir ? { claudeConfigDir: entry.claudeConfigDir } : {}),
          ...(entry.worktreeBaseRef ? { baseRef: entry.worktreeBaseRef } : {}),
          portal: entry.portal ? { name: entry.portal.name, notifyTo: entry.portal.notifyTo ?? [] } : null,
          apps: ids.map((id) => ({
            id,
            inManifest: manifest.includes(id),
            portal: Boolean(entry.portal?.apps[id]),
            ...(entry.portal?.apps[id]
              ? { name: entry.portal.apps[id].name, ...(entry.portal.apps[id].description ? { description: entry.portal.apps[id].description } : {}) }
              : {}),
            explore: (entry.explore ?? []).includes(id),
            nightly: (entry.explore ?? []).includes(id) && !(entry.exploreNightlyOff ?? []).includes(id),
            knowledgePortal: !(entry.knowledge?.portalOff ?? []).includes(id),
            knowledgePreviews: (entry.knowledge?.previews ?? []).includes(id),
            ...(entry.linear?.explorationProject?.[id] ? { project: entry.linear.explorationProject[id] } : {}),
          })),
          linear: entry.linear ? { apiKeyEnv: entry.linear.apiKeyEnv, connected: Boolean(linearKey(entry)), projects: await linearProjects(entry) } : null,
          deploy: entry.deploy
            ? { prerelease: entry.deploy.prerelease === true, selective: entry.deploy.selective === true, auto: entry.deploy.auto?.tag ?? null }
            : null,
          agent: { model: entry.agent?.model ?? '', effort: entry.agent?.effort ?? '' },
          autoMerge: entry.autoMerge !== false,
          mergeAsAdmin: entry.mergeAsAdmin === true,
          knowledgeCode: entry.knowledge?.code === true,
          concurrency: entry.concurrency ?? null,
          // Where its apps come from (#925): the repo's own file, which
          // wins, and the one ronin keeps for it.
          manifest: { own, stored: entry.appManifest ?? null },
        };
      }),
    ),
  };
}

function setNightlyOff(raw: Raw, id: string, off: boolean): void {
  const list = ((raw.exploreNightlyOff as string[] | undefined) ?? []).filter((a) => a !== id);
  if (off) list.push(id);
  if (list.length) raw.exploreNightlyOff = list;
  else delete raw.exploreNightlyOff;
}

// The bitácora's switches (#437): each a list of apps in `knowledge`, gone
// when empty.
function setKnowledgeList(raw: Raw, key: 'portalOff' | 'previews', id: string, inList: boolean): void {
  const knowledge = { ...((raw.knowledge as Record<string, string[]> | undefined) ?? {}) };
  const list = (knowledge[key] ?? []).filter((a) => a !== id);
  if (inList) list.push(id);
  if (list.length) knowledge[key] = list;
  else delete knowledge[key];
  if (Object.keys(knowledge).length) raw.knowledge = knowledge;
  else delete raw.knowledge;
}

// A manifest in Ajustes' log: its apps, not its text.
function manifestLabel(text: string | null): string {
  if (text === null) return 'ninguno';

  try {
    return `con ${Object.keys(parseAppManifest(text).apps).join(', ')}`;
  } catch {
    return 'uno que no se lee';
  }
}

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : undefined);
const yesNo = (value: unknown) => (value ? 'sí' : 'no');

// Applies one change to the repo's raw entry, as it is stored (so what
// the page doesn't touch stays as it was), and says what changed.
function apply(
  raw: Raw,
  body: Record<string, unknown>,
  manifest: string[],
  admin: string,
  choices: ModelChoices,
): Array<{ what: string; from: string; to: string }> {
  const changes: Array<{ what: string; from: string; to: string }> = [];
  const portal = raw.portal as { name: string; apps: Record<string, { name: string; description?: string }>; notifyTo?: string[] } | undefined;

  if (body.baseRef !== undefined) {
    const ref = body.baseRef === null ? '' : str(body.baseRef);
    if (ref === undefined || (ref && !/^[\w./-]+$/.test(ref))) throw new SettingsError('La rama base no es válida (p. ej. origin/main).');
    const before = (raw.worktreeBaseRef as string | undefined) ?? '';
    if (ref) raw.worktreeBaseRef = ref;
    else delete raw.worktreeBaseRef;
    if (before !== ref)
      changes.push({ what: 'rama base', from: before || `la de .env (${config.worktreeBaseRef})`, to: ref || `la de .env (${config.worktreeBaseRef})` });
  }

  // Its checkout and its Claude account (#662).
  if (body.productRepoPath !== undefined) {
    const path = str(body.productRepoPath);
    if (!path || !path.startsWith('/')) throw new SettingsError('El checkout es una ruta absoluta, p. ej. /repos/acme/tienda/repo.');
    const before = raw.productRepoPath as string;
    raw.productRepoPath = path;
    if (before !== path) changes.push({ what: 'checkout', from: before, to: path });
  }
  if (body.claudeConfigDir !== undefined) {
    const dir = body.claudeConfigDir === null ? '' : str(body.claudeConfigDir);
    if (dir === undefined || (dir && !dir.startsWith('/')))
      throw new SettingsError('La cuenta de Claude es la ruta absoluta de su carpeta, o vacía para la global.');
    const before = (raw.claudeConfigDir as string | undefined) ?? '';
    if (dir) raw.claudeConfigDir = dir;
    else delete raw.claudeConfigDir;
    if (before !== dir) changes.push({ what: 'cuenta de Claude', from: before || 'la global', to: dir || 'la global' });
  }

  // The ronin.app.json ronin keeps for the repo (#925): checked as the
  // repo's would be, so one that wouldn't bring an app up is never saved.
  if (body.appManifest !== undefined) {
    if (body.appManifest !== null && typeof body.appManifest !== 'string') throw new SettingsError('El manifiesto es el texto de un ronin.app.json.');
    const text = typeof body.appManifest === 'string' && body.appManifest.trim() ? body.appManifest : null;
    if (text !== null) {
      try {
        parseAppManifest(text);
      } catch (error) {
        throw new SettingsError((error as Error).message);
      }
    }
    const before = (raw.appManifest as { text: string } | undefined)?.text ?? null;
    if (before !== text) {
      if (text === null) delete raw.appManifest;
      else raw.appManifest = { text, by: admin, at: new Date().toISOString() };
      changes.push({ what: 'manifiesto guardado en ronin', from: manifestLabel(before), to: manifestLabel(text) });
    }
  }

  if (body.portalName !== undefined) {
    const name = str(body.portalName);
    if (!portal) throw new SettingsError('Este repositorio no está en el portal: hace falta al menos una aplicación en el portal.');
    if (!name) throw new SettingsError('El nombre en el portal no puede quedar vacío.');
    if (portal.name !== name) changes.push({ what: 'nombre en el portal', from: portal.name, to: name });
    portal.name = name;
  }

  if (body.app !== undefined) {
    const app = (body.app ?? {}) as Record<string, unknown>;
    const id = str(app.id);
    if (!id) throw new SettingsError('Falta la aplicación.');
    const known = manifest.includes(id) || Boolean(portal?.apps[id]) || ((raw.explore as string[] | undefined) ?? []).includes(id);
    if (!known) throw new SettingsError(`${id} no está en el ronin.app.json del repositorio.`);
    if (app.portal !== undefined) {
      const on = app.portal === true;
      const was = Boolean(portal?.apps[id]);
      if (on && !was) {
        if (!manifest.includes(id)) throw new SettingsError(`${id} ya no está en el ronin.app.json del repositorio: no se puede agregar al portal.`);
        if (!portal) raw.portal = { name: raw.productRepo.split('/')[1], apps: { [id]: { name: id } } };
        else portal.apps[id] = { name: id };
      } else if (!on && was) {
        if (Object.keys(portal!.apps).length === 1)
          throw new SettingsError('Es la única aplicación del portal en este repositorio: el portal necesita al menos una.');
        delete portal!.apps[id];
      }
      if (on !== was) changes.push({ what: `${id} · en el portal`, from: yesNo(was), to: yesNo(on) });
    }
    const portalApp = (raw.portal as typeof portal)?.apps[id];
    for (const field of ['name', 'description'] as const) {
      if (app[field] === undefined) continue;
      if (!portalApp) throw new SettingsError(`${id} no está en el portal.`);
      const value = str(app[field]) ?? '';
      if (field === 'name' && !value) throw new SettingsError('El nombre de la aplicación en el portal no puede quedar vacío.');
      const before = portalApp[field] ?? '';
      if (value) portalApp[field] = value;
      else delete portalApp[field];
      if (before !== value)
        changes.push({ what: `${id} · ${field === 'name' ? 'nombre en el portal' : 'descripción'}`, from: before || '—', to: value || '—' });
    }
    if (app.explore !== undefined) {
      const list = ((raw.explore as string[] | undefined) ?? []).filter((a) => a !== id);
      const was = ((raw.explore as string[] | undefined) ?? []).includes(id);
      if (app.explore === true) list.push(id);
      if (list.length) raw.explore = list;
      else delete raw.explore;
      if (was !== (app.explore === true)) changes.push({ what: `${id} · exploración`, from: yesNo(was), to: yesNo(app.explore) });
      // Out of the exploration, it's out of what skips the night too.
      if (app.explore !== true) setNightlyOff(raw, id, false);
    }
    // The nightly exploration of an app ronin explores (#426): off, it stays
    // in Exploraciones and is explored on demand only.
    if (app.nightly !== undefined) {
      if (typeof app.nightly !== 'boolean') throw new SettingsError('Exploración nocturna: es sí o no.');
      if (!((raw.explore as string[] | undefined) ?? []).includes(id)) throw new SettingsError(`${id} no se explora: primero prende su exploración.`);
      const was = !((raw.exploreNightlyOff as string[] | undefined) ?? []).includes(id);
      setNightlyOff(raw, id, !app.nightly);
      if (was !== app.nightly) changes.push({ what: `${id} · exploración nocturna`, from: yesNo(was), to: yesNo(app.nightly) });
    }
    // The app's bitácora (#437): its portal runs use it unless turned off,
    // its previews only once turned on.
    for (const [field, key, what] of [
      ['knowledgePortal', 'portalOff', 'bitácora en el portal'],
      ['knowledgePreviews', 'previews', 'bitácora en las previews'],
    ] as const) {
      if (app[field] === undefined) continue;
      if (typeof app[field] !== 'boolean') throw new SettingsError('La bitácora: es sí o no.');
      const listed = ((raw.knowledge as Record<string, string[]> | undefined)?.[key] ?? []).includes(id);
      const was = key === 'portalOff' ? !listed : listed;
      setKnowledgeList(raw, key, id, key === 'portalOff' ? !app[field] : (app[field] as boolean));
      if (was !== app[field]) changes.push({ what: `${id} · ${what}`, from: yesNo(was), to: yesNo(app[field]) });
    }
    if (app.project !== undefined) {
      const linear = raw.linear as { apiKeyEnv: string; explorationProject?: Record<string, string> } | undefined;
      if (!linear) throw new SettingsError('Este repositorio no tiene Linear.');
      const project = app.project === null ? '' : (str(app.project) ?? '');
      const before = linear.explorationProject?.[id] ?? '';
      const map = { ...(linear.explorationProject ?? {}) };
      if (project) map[id] = project;
      else delete map[id];
      if (Object.keys(map).length) linear.explorationProject = map;
      else delete linear.explorationProject;
      if (before !== project) changes.push({ what: `${id} · proyecto de Linear`, from: before || 'ninguno', to: project || 'ninguno' });
    }
  }

  if (body.linear !== undefined) {
    const name = body.linear === null ? '' : (str(body.linear) ?? '');
    if (name && !linearKeyNames().includes(name)) throw new SettingsError(`${name} no está en .env.`);
    const linear = raw.linear as { apiKeyEnv: string } | undefined;
    const before = linear?.apiKeyEnv ?? '';
    if (!name) delete raw.linear;
    else if (linear) linear.apiKeyEnv = name;
    else raw.linear = { apiKeyEnv: name };
    if (before !== name) changes.push({ what: 'Linear', from: before || 'sin Linear', to: name || 'sin Linear' });
  }

  if (body.deploy !== undefined) {
    const d = (body.deploy ?? {}) as Record<string, unknown>;
    for (const k of ['on', 'prerelease', 'selective'])
      if (d[k] !== undefined && typeof d[k] !== 'boolean') throw new SettingsError('Despliegues: cada opción es sí o no.');
    // The automatic batches (#353): the tag's pattern, or null for none.
    if (d.auto !== undefined && d.auto !== null && typeof d.auto !== 'string')
      throw new SettingsError('Despliegue automático: el patrón del tag, o vacío para apagarlo.');
    const auto = typeof d.auto === 'string' ? d.auto.trim() : d.auto;
    if (auto) {
      const problem = patternProblem(auto);
      if (problem) throw new SettingsError(problem);
    }
    type Deploy = { prerelease?: boolean; selective?: boolean; auto?: { tag: string } };
    const before = raw.deploy as Deploy | undefined;
    if (d.on === false) delete raw.deploy;
    else {
      if (d.on !== true && !before) throw new SettingsError('Este repositorio no se despliega desde ronin: primero hay que prenderlo.');
      const next: Deploy = { ...(before ?? {}) };
      for (const k of ['prerelease', 'selective'] as const) {
        if (d[k] === true) next[k] = true;
        else if (d[k] === false) delete next[k];
      }
      if (auto) next.auto = { tag: auto };
      else if (auto !== undefined) delete next.auto;
      if (next.auto && !next.selective)
        throw new SettingsError(
          'El despliegue automático necesita «Solo lo que elijas»: el lote se arma con los pull requests de los pedidos sobre el último release.',
        );
      raw.deploy = next;
    }
    const label = (x: Deploy | undefined) =>
      x
        ? ['sí', x.prerelease ? 'pre-release' : '', x.selective ? 'pull requests elegidos' : '', x.auto ? `automático (${x.auto.tag})` : '']
            .filter(Boolean)
            .join(', ')
        : 'no';
    if (label(before) !== label(raw.deploy as typeof before))
      changes.push({ what: 'despliegues', from: label(before), to: label(raw.deploy as typeof before) });
  }

  if (body.concurrency !== undefined) {
    const value = body.concurrency;
    if (value !== null && (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_REPO_CONCURRENCY))
      throw new SettingsError(`Tareas en paralelo: un número entre 1 y ${MAX_REPO_CONCURRENCY}, o vacío para el general.`);
    const before = (raw.concurrency as number | undefined) ?? null;
    if (value === null) delete raw.concurrency;
    else raw.concurrency = value;
    const label = (n: number | null) => (n === null ? `el general (${config.tickConcurrency})` : String(n));
    if (before !== value) changes.push({ what: 'tareas en paralelo', from: label(before), to: label(value as number | null) });
  }

  if (body.autoMerge !== undefined) {
    if (typeof body.autoMerge !== 'boolean') throw new SettingsError('Auto-merge: es sí o no.');
    const before = raw.autoMerge !== false;
    // On is the default: only false is written.
    if (body.autoMerge) delete raw.autoMerge;
    else raw.autoMerge = false;
    if (before !== body.autoMerge) changes.push({ what: 'auto-merge en los pull requests de ronin', from: yesNo(before), to: yesNo(body.autoMerge) });
  }

  // A PR approved in ronin merged with --admin (#658): off by default, so
  // only true is written.
  if (body.mergeAsAdmin !== undefined) {
    if (typeof body.mergeAsAdmin !== 'boolean') throw new SettingsError('Mergear como administrador: es sí o no.');
    const before = raw.mergeAsAdmin === true;
    if (body.mergeAsAdmin) raw.mergeAsAdmin = true;
    else delete raw.mergeAsAdmin;
    if (before !== body.mergeAsAdmin)
      changes.push({ what: 'mergear como administrador lo aprobado en ronin', from: yesNo(before), to: yesNo(body.mergeAsAdmin) });
  }

  // The bitácora in the runs that change code (#442): for the whole repo,
  // off by default, so only true is written.
  if (body.knowledgeCode !== undefined) {
    if (typeof body.knowledgeCode !== 'boolean') throw new SettingsError('La bitácora en las corridas de código: es sí o no.');
    const knowledge = { ...((raw.knowledge as Record<string, unknown> | undefined) ?? {}) };
    const before = knowledge.code === true;
    if (body.knowledgeCode) knowledge.code = true;
    else delete knowledge.code;
    if (Object.keys(knowledge).length) raw.knowledge = knowledge;
    else delete raw.knowledge;
    if (before !== body.knowledgeCode)
      changes.push({ what: 'bitácora en las corridas que cambian código', from: yesNo(before), to: yesNo(body.knowledgeCode) });
  }

  if (body.agent !== undefined) {
    const a = (body.agent ?? {}) as Record<string, unknown>;
    const agent = { ...((raw.agent as Record<string, unknown> | undefined) ?? {}) };
    for (const [field, allowed] of [
      ['model', choices.models],
      ['effort', choices.efforts],
    ] as const) {
      if (a[field] === undefined) continue;
      const value = a[field] === null ? '' : (str(a[field]) ?? '');
      if (value && !allowed.includes(value)) throw new SettingsError(`${field === 'model' ? 'Ese modelo' : 'Ese esfuerzo'} no existe.`);
      const before = (agent[field] as string | undefined) ?? '';
      if (value) agent[field] = value;
      else delete agent[field];
      if (before !== value)
        changes.push({
          what: field === 'model' ? 'modelo de los agentes' : 'esfuerzo de los agentes',
          from: before || 'el general',
          to: value || 'el general',
        });
    }
    if (Object.keys(agent).length) raw.agent = agent;
    else delete raw.agent;
  }

  if (body.notifyTo !== undefined) {
    if (!portal) throw new SettingsError('Este repositorio no está en el portal.');
    if (!Array.isArray(body.notifyTo) || body.notifyTo.some((a) => typeof a !== 'string')) throw new SettingsError('notifyTo es una lista de correos.');
    const keep = (body.notifyTo as string[]).map((a) => a.trim()).filter(Boolean);
    // Only taking addresses off: who gets what is chosen in Notificaciones now.
    if (keep.some((a) => !(portal.notifyTo ?? []).includes(a)))
      throw new SettingsError('Desde aquí solo se quitan correos de portal.notifyTo; cada persona elige los suyos en Notificaciones.');
    const before = portal.notifyTo ?? [];
    if (keep.length) portal.notifyTo = keep;
    else delete portal.notifyTo;
    if (before.length !== keep.length) changes.push({ what: 'portal.notifyTo', from: before.join(', ') || '—', to: keep.join(', ') || '—' });
  }
  return changes;
}

export async function editRepo(admin: string, repo: string, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const entry = entries.find((e) => e.productRepo === repo);
  if (!entry) throw new SettingsError('Ese repositorio no está en ronin.', { status: 404 });
  const manifest = await repoApps(entry);
  // Its account's models, once read (#1019); ronin's names until then.
  const { kind, account } = repoAccount(entry);
  const changes = await editInDb(repo, body, manifest, admin, await accountModelChoices(kind, account));
  for (const change of changes) await record({ login: admin, what: `Repositorios · ${repo} · ${change.what}`, from: change.from, to: change.to });
  if (changes.length) log.info(`repositorios: ${admin} cambió ${repo}: ${changes.map((c) => c.what).join(', ')}`);
  return { changed: changes.length };
}

type Change = { what: string; from: string; to: string };

// Its project's entry, locked while it changes, and checked with the
// others as loadRepos would read them.
async function editInDb(repo: string, body: Record<string, unknown>, manifest: string[], admin: string, choices: ModelChoices): Promise<Change[]> {
  return getDb()
    .transaction()
    .execute(async (trx) => {
      const rows = await trx.selectFrom('projects').select(['repo', 'config']).where('archived_at', 'is', null).orderBy('id').forUpdate().execute();
      const list = rows.filter((r) => typeof r.config?.productRepo === 'string').map((r) => ({ ...r.config }) as Raw);
      const raw = list.find((e) => e.productRepo === repo);
      if (!raw) throw new SettingsError('Ese repositorio no está en la base.', { status: 404 });
      const found = apply(raw, body, manifest, admin, choices);
      if (!found.length) return found;
      try {
        validateRepos(list);
      } catch (error) {
        throw new SettingsError(`No se guardó: el repositorio quedaría mal. ${(error as Error).message}`);
      }
      await trx
        .updateTable('projects')
        .set({ config: JSON.stringify(raw) })
        .where('repo', '=', repo)
        .execute();
      return found;
    });
}
