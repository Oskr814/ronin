import { currentRepo, type ManifestVersion, type StoredManifest } from '@platform/agents/repo-context.js';
import { validateRepos } from '@platform/config/repos.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { APP_MANIFEST_FILE } from './manifest.js';

// The versions of the manifest ronin keeps for a repo (#925): the current
// one in the repo's `appManifest`, and the ones before it in its `history`,
// newest first. Each says who made it (a person's login, or `ronin` for its
// agent), why, and when. It lives where the repo's configuration does, its
// project's `config` in the database: a manifest is a few KB, and a bounded
// history fits there without a table of its own.

// How many earlier versions are kept.
export const MANIFEST_HISTORY_MAX = 20;

// Who a version is by when ronin's agent made it, or ronin took it from the
// repository.
export const RONIN_AUTHOR = 'ronin';

// A version without its history: what goes into a history.
const versionOf = ({ text, by, at, why }: ManifestVersion): ManifestVersion => ({ text, by, at, ...(why ? { why } : {}) });

// `next` as the current version, with `current` the first of its history.
// The same text is no new version: `current` stays as it was.
export function withVersion(current: StoredManifest | null | undefined, next: ManifestVersion): StoredManifest {
  if (current?.text === next.text) return current;

  const history = current ? [versionOf(current), ...(current.history ?? [])].slice(0, MANIFEST_HISTORY_MAX) : [];

  return { ...versionOf(next), ...(history.length ? { history } : {}) };
}

// Back to the earlier version made at `at`, as a new version by `by`: the
// one that was current stays in the history, so going back can be undone.
export function revertTo(current: StoredManifest, at: string, by: string, now = new Date()): StoredManifest {
  const target = (current.history ?? []).find((v) => v.at === at);
  if (!target) throw new Error('Esa versión del manifiesto ya no está en el historial.');

  return withVersion(current, { text: target.text, by, at: now.toISOString(), why: `Volver a la versión del ${at.slice(0, 10)}` });
}

// Saves `version` as the repo's current manifest, in its project's entry,
// locked while it changes. `onlyIfNone`: only when ronin keeps none yet (a
// manifest taken from the repository, which another preview may have taken
// in first). Returns what's kept now, and updates the active repo's entry
// if it's this one, so the rest of the run reads it.
export async function saveManifestVersion(
  repo: string,
  version: Omit<ManifestVersion, 'at'>,
  opts: { onlyIfNone?: boolean } = {},
): Promise<StoredManifest | null> {
  const kept = await getDb()
    .transaction()
    .execute(async (trx) => {
      const row = await trx.selectFrom('projects').select(['config']).where('repo', '=', repo).where('archived_at', 'is', null).forUpdate().executeTakeFirst();
      if (!row || typeof row.config?.productRepo !== 'string') return null;

      const raw = { ...row.config };
      const current = raw.appManifest as StoredManifest | undefined;
      if (opts.onlyIfNone && current) return current;

      const next = withVersion(current, { ...version, at: new Date().toISOString() });
      if (next === current) return current;

      raw.appManifest = next;
      validateRepos([raw]);
      await trx
        .updateTable('projects')
        .set({ config: JSON.stringify(raw) })
        .where('repo', '=', repo)
        .execute();
      log.info(`${repo}: ${APP_MANIFEST_FILE} guardado en ronin por ${version.by}${version.why ? ` (${version.why})` : ''}`);

      return next;
    });
  const active = currentRepo();
  if (kept && active?.productRepo === repo) active.appManifest = kept;

  return kept;
}

// The repository's ronin.app.json, taken in as ronin's first version while
// ronin keeps none: from then on, ronin's wins.
export async function adoptRepoManifest(repo: string, text: string, ref: string): Promise<StoredManifest | null> {
  return saveManifestVersion(repo, { text, by: RONIN_AUTHOR, why: `Tomado del ${APP_MANIFEST_FILE} del repositorio (${ref})` }, { onlyIfNone: true });
}
