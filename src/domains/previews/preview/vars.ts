import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { seal, unseal } from '@platform/crypto/sealed.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { reservedVar, VAR_NAME, type AppVars } from '@domains/runtime/app.js';

// The variables a person gives a PR's preview (#1162). A value comes from
// their browser to the API and is kept sealed, to bring the preview back
// after a pause or a restart; only the worker that runs the app opens it.
// Nothing else says it: the dashboard, the chat, the agents and the logs
// have its name. They go when the preview is taken down.

export interface PreviewVar {
  name: string;
  by: string;
  at: string;
}

export interface VarsChange {
  set: Array<{ name: string; value: string }>;
  remove: string[];
}

export const MAX_VARS = 100;
export const MAX_VALUE = 16_000;

// With no preview to go with (it never came up, or died without being taken
// down), how long they wait for the next try.
const UNUSED_MS = 24 * 60 * 60_000;

const NO_KEY = 'Falta RONIN_CONNECTIONS_KEY en .env: sin ella no se pueden guardar las variables de una preview.';

// Sealed for its PR and its name: moved to another row, it doesn't open.
const purposeOf = (repo: string, pr: number, name: string) => `preview-var:${repo}#${pr}:${name}`;

const repo = () => activeRepo().productRepo;

// Says which name is wrong, never its value.
function check(change: VarsChange): void {
  for (const { name, value } of change.set) {
    if (!VAR_NAME.test(name)) throw new DomainError('El nombre de una variable lleva solo letras, números y guiones bajos, y no empieza con un número.');
    if (reservedVar(name)) throw new DomainError(`${name} la usa ronin: no se puede cambiar.`);
    if (!value) throw new DomainError(`Falta el valor de ${name}.`);
    if (value.length > MAX_VALUE || value.includes('\0'))
      throw new DomainError(`El valor de ${name} no se puede usar: es demasiado largo o tiene un carácter nulo.`);
  }
}

export async function changePreviewVars(prNumber: number, change: VarsChange, by: string): Promise<void> {
  check(change);
  if (!config.connectionsKey) throw new DomainError(NO_KEY, { status: 409 });

  await getDb()
    .transaction()
    .execute(async (tx) => {
      const own = tx.deleteFrom('preview_vars').where('repo', '=', repo()).where('pr', '=', prNumber);
      if (change.remove.length) await own.where('name', 'in', change.remove).execute();

      for (const { name, value } of change.set) {
        const values = { value_sealed: seal(value, config.connectionsKey, purposeOf(repo(), prNumber, name)), set_by: by, set_at: sql<string>`now()` };
        await tx
          .insertInto('preview_vars')
          .values({ repo: repo(), pr: prNumber, name, ...values })
          .onConflict((oc) => oc.columns(['repo', 'pr', 'name']).doUpdateSet(values))
          .execute();
      }

      const { n } = await tx
        .selectFrom('preview_vars')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('repo', '=', repo())
        .where('pr', '=', prNumber)
        .executeTakeFirstOrThrow();
      if (Number(n) > MAX_VARS) throw new DomainError(`Una preview lleva hasta ${MAX_VARS} variables.`);
    });

  log.info(
    `preview pull request #${prNumber}: ${by} cambió sus variables (${[...change.set.map((v) => v.name), ...change.remove.map((n) => `-${n}`)].join(', ')})`,
  );
}

const rowsOf = (prNumber: number) =>
  getDb().selectFrom('preview_vars').selectAll().where('repo', '=', repo()).where('pr', '=', prNumber).orderBy('name').execute();

export async function listPreviewVars(prNumber: number): Promise<PreviewVar[]> {
  return (await rowsOf(prNumber)).map((row) => ({ name: row.name, by: row.set_by, at: new Date(row.set_at).toISOString() }));
}

// What the worker gives the app, and which version of them it is: what
// tells whether the app up already has them (PreviewState.varsVersion).
export async function readPreviewVars(prNumber: number): Promise<{ vars: AppVars; version: string }> {
  const rows = await rowsOf(prNumber);
  const vars: AppVars = {};
  for (const row of rows) {
    const value = unseal(row.value_sealed, config.connectionsKey, purposeOf(row.repo, row.pr, row.name));
    // Sealed with another key: the app goes without it, and its name says which.
    if (value === null) log.error(`preview pull request #${prNumber}: no se pudo abrir la variable ${row.name}; hay que definirla otra vez`);
    else vars[row.name] = value;
  }
  // Of the sealed values, each with its own random bytes: it changes with every save, and says nothing of them.
  const version = rows.length
    ? createHash('sha256')
        .update(rows.map((row) => `${row.name}=${row.value_sealed}`).join('\n'))
        .digest('hex')
    : '';

  return { vars, version };
}

export const previewVarsOf = async (prNumber: number): Promise<AppVars> => (await readPreviewVars(prNumber)).vars;

export async function dropPreviewVars(prNumber: number): Promise<void> {
  await getDb().deleteFrom('preview_vars').where('repo', '=', repo()).where('pr', '=', prNumber).execute();
}

// The ones no preview uses, a day after they were given (sweep.ts).
export async function sweepPreviewVars(now: Date = new Date()): Promise<void> {
  const gone = await getDb()
    .deleteFrom('preview_vars')
    .where('repo', '=', repo())
    .where('set_at', '<', new Date(now.getTime() - UNUSED_MS))
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('pr_previews')
            .select('pr_previews.pr')
            .whereRef('pr_previews.repo', '=', 'preview_vars.repo')
            .whereRef('pr_previews.pr', '=', 'preview_vars.pr'),
        ),
      ),
    )
    .returning(['pr', 'name'])
    .execute();
  if (gone.length) log.info(`preview: se borraron ${gone.length} variables que ninguna preview usa`);
}
