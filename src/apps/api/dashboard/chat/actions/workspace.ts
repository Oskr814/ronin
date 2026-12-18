import type { Db } from '@platform/db/db.js';
import { getDb } from '@platform/db/db.js';
import { install } from '@platform/config/reach.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import type { Term } from '@platform/integrations/registry/vocabulary.js';
import { repoApps } from '@domains/runtime/manifest.js';
import { otherTracker } from '@domains/model/tracker-work.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { createIssueFor, type CreatedIssue } from '@apps/api/dashboard/items/create-issue.js';
import { NewIssueError, parseNewIssue } from '@apps/api/dashboard/items/new-issue.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { askSpec } from '@apps/api/dashboard/spec/ask.js';
import { attentionFor } from '../attention.js';
import { workspaceActionsOf, workspaceIdOf, workspaceRepos } from '../workspace.js';
import { failureOf } from './check.js';

// What the workspace's chat asks for (#1083), checked against Hoy's list
// for who wrote the message: issues created as Nuevo issue does, each in
// its repo, with its spec when ronin interviewed for one; and what needs
// someone, read with their access.

export interface PlannedIssue {
  entry: RepoEntry;
  title: string;
  body: string;
  spec: boolean;
  app?: string;
  // The spec's first message: what the interview said.
  start?: string;
}

export type WorkspaceChecked = { ok: true; headSha: null; repos: string[]; issues: PlannedIssue[] } | { ok: false; why: string };

const NOT_OFFERED = 'Aquí no se ofrece eso.';

interface AskedIssue {
  title: string;
  body: string;
  repo?: string;
  spec?: boolean;
  app?: string;
  start?: string;
}

async function planned(asked: AskedIssue, entries: RepoEntry[], may: string[]): Promise<PlannedIssue | string> {
  const repo = asked.repo ?? (may.length === 1 ? may[0] : undefined);
  if (!repo) return `Falta el repositorio de «${asked.title}»: uno de ${may.join(', ')}.`;
  const entry = entries.find((e) => e.productRepo === repo);
  if (!entry || !may.includes(repo)) return `En ${repo} no se crean issues desde aquí: uno de ${may.join(', ')}.`;

  // As Nuevo issue checks it, with its apps for a spec.
  const apps = asked.spec ? await repoApps(entry) : [];
  const app = asked.app ?? (apps.length === 1 ? apps[0] : undefined);
  try {
    parseNewIssue({ title: asked.title, body: asked.body, after: asked.spec ? 'spec' : 'none', app }, apps, {
      personal: install().takes === 'delegated',
      tracker: Boolean(await otherTracker(repo)),
    });
  } catch (error) {
    if (error instanceof NewIssueError) return `«${asked.title}»: ${error.message}`;
    throw error;
  }

  return { entry, title: asked.title, body: asked.body, spec: Boolean(asked.spec), ...(app ? { app } : {}), ...(asked.start ? { start: asked.start } : {}) };
}

export async function checkWorkspaceAction(row: ChatAction, person: Person, db: Db = getDb()): Promise<WorkspaceChecked> {
  const workspace = workspaceIdOf(row.item);
  const listed = (await workspaceActionsOf(db, workspace, person.access)).find((a) => a.id === row.action);
  if (!listed) return { ok: false, why: NOT_OFFERED };
  if (row.action !== 'new-issue') return { ok: true, headSha: null, repos: [], issues: [] };

  const entries = await workspaceRepos(db, workspace, person.access);
  const issues: PlannedIssue[] = [];
  for (const asked of (row.input.issues ?? []) as AskedIssue[]) {
    const one = await planned(asked, entries, listed.repos ?? []);
    if (typeof one === 'string') return { ok: false, why: one };
    issues.push(one);
  }

  return { ok: true, headSha: null, repos: listed.repos ?? [], issues };
}

// The workspace's word for them, when all its repos share it.
async function termOf(db: Db, issues: PlannedIssue[]): Promise<Term> {
  const repos = [...new Set(issues.map((i) => i.entry.productRepo))];
  const words = await repoVocabularies(db, repos);
  const terms = repos.map((repo) => words[repo]!.issue);

  return terms.every((t) => t.one === terms[0]!.one) ? terms[0]! : { one: 'issue', many: 'issues', article: 'el', prefix: '#' };
}

// «Crear 3 issues»: each one whole, with its repo when there's a choice.
export async function issuesCard(db: Db, checked: Extract<WorkspaceChecked, { ok: true }>): Promise<ChatActionCard> {
  const { issues } = checked;
  const term = await termOf(db, issues);
  const where = checked.repos.length > 1;
  const value = issues
    .map((issue, i) => [`**${issues.length > 1 ? `${i + 1}. ` : ''}${issue.title}**${where ? ` · ${issue.entry.productRepo}` : ''}`, issue.body].join('\n\n'))
    .join('\n\n---\n\n');
  const specs = issues.filter((i) => i.spec).map((i) => `Al crear «${i.title}», ronin empieza su spec${i.app ? ` en ${i.app}` : ''}.`);

  return {
    title: issues.length === 1 ? `Crear ${term.article} ${term.one}` : `Crear ${issues.length} ${term.many}`,
    button: 'Crear',
    text: { label: issues.length === 1 ? 'Título y descripción' : 'Títulos y descripciones', value },
    notes: ['Se crean a tu nombre.', ...specs],
  };
}

interface Made {
  id: string;
  ref: string;
  title: string;
  url: string;
}

const refOf = (created: CreatedIssue) => (created.number !== undefined ? `#${created.number}` : (created.key ?? created.id));

// One by one, as Nuevo issue; the ones made stay if one fails, and the card says which.
async function createIssues(person: Person, issues: PlannedIssue[], wake?: Wake): Promise<Record<string, unknown>> {
  const made: Made[] = [];
  for (const issue of issues) {
    try {
      const raw = { title: issue.title, body: issue.body, after: issue.spec ? 'spec' : 'none', ...(issue.app ? { app: issue.app } : {}) };
      const created = await createIssueFor(person.session, issue.entry, raw, wake);
      made.push({ id: created.id, ref: refOf(created), title: issue.title, url: created.url });
      if (issue.spec)
        await askSpec(
          getDb(),
          { login: person.session.login, access: person.access },
          { item: created.id, ...(issue.start ? { text: issue.start } : {}), app: issue.app ?? null },
        );
    } catch (error) {
      if (!made.length) throw error;

      return { created: made, failed: `«${issue.title}»: ${failureOf(error, `crear «${issue.title}»`)}` };
    }
  }

  return { created: made };
}

export async function runWorkspaceAction(person: Person, row: ChatAction, checked: WorkspaceChecked, wake?: Wake): Promise<Record<string, unknown>> {
  if (!checked.ok) throw new Error(checked.why);
  if (row.action === 'new-issue') return createIssues(person, checked.issues, wake);
  if (row.action === 'attention') {
    const repos = (await workspaceRepos(getDb(), workspaceIdOf(row.item), person.access)).map((e) => e.productRepo);

    return { attention: await attentionFor(person.access, person.session.login, repos) };
  }

  throw new Error(`chat: no se sabe hacer "${row.action}" en el workspace`);
}
