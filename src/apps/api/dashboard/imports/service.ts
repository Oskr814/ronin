import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import type { ChangeText, ChangeTexts } from '@platform/integrations/contract/code-content.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import type { Access } from '@domains/access/types.js';
import { refKey } from '@domains/model/keys.js';
import { dispatchOutbox } from '@domains/model/outbox/outbox.js';
import { LinkError, linkPr } from '@domains/model/linked-changes.js';
import { planImport, type PlannedIssue } from '@domains/model/imports/plan.js';
import { importWorks, knownWorks, takenPrs, unsurePrsOf, type ImportDone, type ImportedIssue } from '@domains/model/imports/save.js';
import { expireGithub } from '../items/github.js';
import { forgetOpen } from '../items/tracker.js';
import { importTarget, type ImportTarget } from './target.js';

// Importing what the tracker has and ronin doesn't (#1292): the review, with
// the pull requests found for each issue, and the import the person confirms.

// How many open pull requests of each repository are read, the last changed
// first: one page of GitHub's. The merged and closed ones aren't looked at:
// reading them all took most of the wait.
const PRS_READ = 100;
// The review and what it saves go by the same read.
const KEPT_MS = 15 * 60_000;

interface Read {
  at: Date;
  texts: ChangeTexts;
}
const reads = new Map<string, { at: number; read: Promise<Read> }>();

async function readPrs(repo: string): Promise<Read> {
  const at = new Date();
  const { code, project } = await codeOf(repo);

  return { at, texts: await code.changeTexts(project, { first: PRS_READ, state: 'open' }) };
}

function prsOf(repo: string, fresh: boolean): Promise<Read> {
  for (const [key, { at }] of reads) if (Date.now() - at > KEPT_MS) reads.delete(key);
  const had = reads.get(repo);
  if (had && !fresh) return had.read;

  const read = readPrs(repo);
  reads.set(repo, { at: Date.now(), read });
  read.catch(() => {
    if (reads.get(repo)?.read === read) reads.delete(repo);
  });

  return read;
}

export const forgetImportReads = (): void => reads.clear();

export interface ImportReview {
  issues: PlannedIssue[];
  repos: string[];
  // The repositories with more open pull requests than the ones read, and how many were.
  cut: { repos: string[]; read: number } | null;
}

interface Planned {
  target: ImportTarget;
  review: ImportReview;
  changes: Map<string, ChangeText[]>;
  // Since when a pull request is a new one.
  readAt: Date | null;
}

async function plan(access: Access, item: string, withPrs: boolean, fresh: boolean): Promise<Planned> {
  const db = getDb();
  const target = await importTarget(access, item);
  const found = withPrs ? await Promise.all(target.repos.map(async (repo) => ({ repo, ...(await prsOf(repo, fresh)) }))) : [];
  const changes = new Map(found.map((f) => [f.repo, f.texts.changes]));
  const [known, taken] = await Promise.all([
    knownWorks(
      db,
      target.connectionId,
      target.works.map((w) => w.ref.id),
    ),
    takenPrs(
      db,
      found.flatMap((f) => f.texts.changes.map((c) => refKey(f.repo, c.number))),
    ),
  ]);
  const cut = found.filter((f) => f.texts.more).map((f) => f.repo);

  return {
    target,
    review: {
      issues: planImport({ works: target.works, changes, repos: target.repos, repo: target.repos[0]!, known, taken }),
      repos: target.repos,
      cut: cut.length ? { repos: cut, read: PRS_READ } : null,
    },
    changes,
    readAt: found.length ? new Date(Math.min(...found.map((f) => f.at.getTime()))) : null,
  };
}

export async function reviewImport(access: Access, item: string, withPrs: boolean): Promise<ImportReview> {
  return (await plan(access, item, withPrs, true)).review;
}

// What the person confirmed: each issue's repo and pull requests. One not
// named keeps what the review said, so an issue added to the project
// meanwhile isn't lost.
export interface Confirmed {
  item: string;
  prs: boolean;
  issues: Array<{ id: string; repo: string; prs: number[] }>;
}

export async function confirmImport(person: { access: Access; login: string }, asked: Confirmed): Promise<ImportDone> {
  const db = getDb();
  const { target, review, changes, readAt } = await plan(person.access, asked.item, asked.prs, false);
  const chosen = new Map(asked.issues.map((i) => [i.id, i]));

  const picks = review.issues.flatMap((issue) => {
    const said = chosen.get(issue.id);
    // What the model has keeps its repo; a repository that isn't the workspace's can't be imported.
    const repo = issue.inRonin || !issue.repo ? issue.repo : (said?.repo ?? issue.repo);
    if (!repo) return [];
    if (!target.repos.includes(repo)) throw new DomainError(`${repo} no es un repositorio de ese workspace.`, { status: 400 });

    const offered = issue.prs.filter((p) => p.repo === repo);
    const numbers = said ? said.prs : offered.filter((p) => p.picked).map((p) => p.number);
    const odd = numbers.find((n) => !offered.some((p) => p.number === n));
    if (odd !== undefined)
      throw new DomainError(`#${odd} no es uno de los pull requests encontrados para ${issue.key}. Vuelve a revisar la importación.`, { status: 409 });

    // Nothing to do for one the model has (a spec's part among them), unless it gets a pull request.
    if (issue.inRonin && !numbers.length && !offered.some((p) => p.unsure)) return [];

    return [{ issue, repo, numbers }];
  });
  twice(picks);

  const picked = new Set(picks.flatMap((p) => p.numbers.map((n) => refKey(p.repo, n))));
  const works = new Map(target.works.map((w) => [w.ref.id, w]));
  const issues = picks.map(({ issue, repo, numbers }): ImportedIssue => {
    const texts = new Map((changes.get(repo) ?? []).map((c) => [c.number, c]));

    return {
      work: works.get(issue.id)!,
      repo,
      prs: numbers.map((n) => texts.get(n)!),
      unsure: issue.prs
        .filter((p) => p.unsure && p.repo === repo && !picked.has(refKey(p.repo, p.number)))
        .map((p) => {
          const { author, ...text } = texts.get(p.number)!;
          return {
            number: text.number,
            url: text.url,
            title: text.title,
            branch: text.branch,
            draft: text.draft,
            headSha: text.headSha,
            state: text.state,
            author: author ? (author.login ?? author.id) : null,
            repo,
            issues: [issue.key, ...p.others],
          };
        }),
    };
  });

  const done = await importWorks(db, issues, { login: person.login, followSince: readAt, projectId: target.projectId });
  log.info(`importación: ${person.login} importó ${done.issues} issues y ${done.prs} pull requests de ${asked.item}`);

  await settled(
    target.connectionId,
    picks.map((p) => p.repo),
  );

  return done;
}

// A pull request is of one issue.
function twice(picks: Array<{ issue: PlannedIssue; repo: string; numbers: number[] }>): void {
  const owner = new Map<string, string>();
  for (const { issue, repo, numbers } of picks) {
    for (const n of new Set(numbers)) {
      const key = refKey(repo, n);
      const had = owner.get(key);
      if (had) throw new DomainError(`#${n} está marcado en ${had} y en ${issue.key}: un pull request es de un solo issue.`, { status: 400 });
      owner.set(key, issue.key);
    }
  }
}

// One of the pull requests of several issues is this one's: the person says
// so on its page. The others stop waiting for it.
export async function claimPr(person: { access: Access; login: string }, asked: { item: string; repo: string; pr: number }): Promise<void> {
  const db = getDb();
  const { connectionId, works, repos } = await importTarget(person.access, asked.item);
  const work = works[0]!;
  const row = await db
    .selectFrom('external_refs')
    .select('entity_id')
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('connection_id', '=', connectionId)
    .where('external_id', '=', work.ref.id)
    .executeTakeFirst();
  const pr = row && (await unsurePrsOf(db, row.entity_id)).find((p) => p.repo === asked.repo && p.number === asked.pr);
  if (!pr || !repos.includes(pr.repo)) throw new DomainError(`#${asked.pr} ya no espera a que se diga de cuál issue es.`, { status: 409 });

  try {
    await linkPr(db, pr.repo, work.ref, pr, person.login);
  } catch (error) {
    if (error instanceof LinkError) throw new DomainError(error.message, { status: 409 });
    throw error;
  }
  log.info(`importación: ${person.login} dijo que #${pr.number} de ${pr.repo} es de ${work.key}`);
  await settled(connectionId, [pr.repo]);
}

// The lists read it again, and the links of the open ones go out to the tracker.
async function settled(connectionId: string, repos: string[]): Promise<void> {
  forgetOpen(connectionId);
  for (const repo of new Set(repos)) expireGithub(repo);
  await dispatchOutbox(getDb(), { registry: connectionRegistry() }).catch((error) =>
    log.error('importación: los enlaces en el tracker salen en la próxima pasada del outbox', error),
  );
}
