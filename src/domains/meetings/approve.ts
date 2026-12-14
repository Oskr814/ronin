import { config } from '@platform/config/config.js';
import { applyLinearSoon, queueLinearAssignment } from '@platform/linear/linear-assign.js';
import { createProject, linearKey, teamContext, type LinearContext } from '@platform/linear/linear-api.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { tryLockResource, unlockResource } from '@platform/locks/locks.js';
import { addEvent, getMeeting, updateMeeting } from './meetings.js';
import type { Meeting, ProposalOutcome, ProposalResult, ProposedCycle, ProposedIssue } from './types.js';
import type { Session } from '@domains/access/types.js';
import { DomainError } from '@platform/errors.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { numberedIssues, type NumberedIssues } from '@platform/integrations/registry/numbered-issues.js';
import { otherTracker } from '@domains/model/tracker-work.js';

// Someone approves what they chose of a meeting's proposals (#62), with
// their edits: the issues and comments go to GitHub as them, through the
// issues contract with the account they connected in «Mis cuentas» (like a
// new issue, §15.11.1); a new project goes to Linear with
// the repo's key, and its issues and their cycles get there through
// linear-assign once the sync brings them. Each proposal's outcome is kept
// as soon as it's known, so trying again never creates one twice.
// With the workspace's issues in another tracker (Linear, #501 B7f), all of
// it goes there through the issues contract — the issues, the comments, the
// projects and the cycles (its `planning`) — written by the connection, once
// per proposal (its key), with the footer that says who approved it: there
// are no accounts per person until #617.

export class ApproveError extends DomainError {}

// The repo's issues by number (GitHub Issues, numberedIssues) and who
// approves in them: their account, or unauthorized without one (the page
// asks to connect it).
interface GithubAs {
  github: NumberedIssues;
  as: IdentityRef;
}

async function githubAs(repo: string, login: string): Promise<GithubAs> {
  const [github, as] = await Promise.all([numberedIssues(repo), codeOf(repo).then((code) => personIdentity(login, code))]);

  return { github, as };
}

// The number of a GitHub issue, from its key (owner/repo#12).
function numberOf(key: string): number {
  return Number(/(\d+)$/.exec(key)?.[1]);
}

const TITLE_MAX = 256;
const BODY_MAX = 60_000;

// What the person chose, by proposal id, with what they changed.
export interface Choice {
  id: string;
  title?: string;
  body?: string;
  lead?: string;
  project?: string;
  cycle?: ProposedCycle | '';
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : undefined);

export function parseChoices(raw: unknown, meeting: Meeting): Choice[] {
  const p = meeting.proposals;
  if (!p) throw new ApproveError('Esa reunión no tiene propuestas.', { status: 409 });
  if (!Array.isArray(raw) || !raw.length) throw new ApproveError('Marca al menos una propuesta.');
  const ids = new Set([...p.projects.flatMap((x) => [x.id, ...x.issues.map((i) => i.id)]), ...p.issues.map((i) => i.id), ...p.comments.map((c) => c.id)]);
  const choices = raw.map((item): Choice => {
    const r = (item ?? {}) as Record<string, unknown>;
    const id = String(r.id ?? '');
    if (!ids.has(id)) throw new ApproveError('Una de las propuestas ya no existe.');
    const title = str(r.title);
    const body = str(r.body);
    if (title !== undefined && (!title || title.length > TITLE_MAX))
      throw new ApproveError(title ? `Un título pasa de ${TITLE_MAX} caracteres.` : 'Un título quedó vacío.');
    if (body !== undefined && (!body || body.length > BODY_MAX))
      throw new ApproveError(body ? 'Una descripción es demasiado larga.' : 'Una descripción quedó vacía.');
    const cycle = r.cycle === undefined ? undefined : r.cycle === '' || r.cycle === 'current' || r.cycle === 'next' ? (r.cycle as Choice['cycle']) : null;
    if (cycle === null) throw new ApproveError('Un ciclo no se entiende.');
    return {
      id,
      ...(title !== undefined ? { title } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(str(r.lead) !== undefined ? { lead: str(r.lead) } : {}),
      ...(str(r.project) !== undefined ? { project: str(r.project) } : {}),
      ...(cycle !== undefined ? { cycle } : {}),
    };
  });
  // An issue of a new project needs the project.
  for (const project of p.projects) {
    if (project.issues.some((i) => choices.some((c) => c.id === i.id)) && !choices.some((c) => c.id === project.id) && !meeting.results?.[project.id]?.ok) {
      throw new ApproveError(`Los issues de "${project.name}" van dentro del proyecto: márcalo también.`);
    }
  }
  return choices;
}

function cycleId(ctx: Pick<LinearContext, 'cycles'> | null, cycle: ProposedCycle | '' | undefined): string | undefined {
  if (!ctx || !cycle) return undefined;
  const current = ctx.cycles.find((c) => c.current);
  if (cycle === 'current') return current?.id;
  return ctx.cycles.find((c) => !c.current && (!current || c.startsAt >= current.endsAt))?.id;
}

const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric', timeZone: config.exploreTimezone }) : null;

// Where it came from, at the end of what's created: never the notes themselves.
export function origin(meeting: Meeting, login: string): string {
  const day = when(meeting.at);
  return `---\n_De la reunión R-${meeting.number}, "${meeting.title}"${day ? ` (${day})` : ''}: lo propuso ronin y lo aprobó ${login} en el tablero._`;
}

const errorText = (error: unknown) =>
  String((error as Error)?.message ?? error)
    .split('\n')[0]
    .slice(0, 300);

export interface ApproveOutcome {
  created: number;
  failed: number;
  status: Meeting['status'];
}

export async function approveMeeting(entry: RepoEntry, n: number, session: Session, raw: unknown): Promise<ApproveOutcome> {
  return withActiveRepo(entry, async () => {
    const resource = `meeting-approve-${n}`;
    if (!(await tryLockResource(resource))) throw new ApproveError('Alguien ya está creando lo de esta reunión.', { status: 409 });
    try {
      return await approve(entry, n, session, raw);
    } finally {
      await unlockResource(resource);
    }
  });
}

async function approve(entry: RepoEntry, n: number, session: Session, raw: unknown): Promise<ApproveOutcome> {
  const meeting = await getMeeting(n);
  if (!meeting || meeting.status !== 'review') throw new ApproveError('Esa reunión no espera revisión.', { status: 409 });
  const choices = parseChoices(raw, meeting);
  const chosen = new Map(choices.map((c) => [c.id, c]));
  const p = meeting.proposals!;
  const tracker = await otherTracker(entry.productRepo);
  const key = tracker ? null : linearKey(entry);
  // GitHub Issues with a Linear key: its team is the one the sync brings
  // this repo's issues to. None (a team chosen for Linear's own issues, and
  // the workspace back on GitHub Issues, #998): no Linear planning, as when
  // the meeting was read; the issues and comments still go to GitHub.
  const ctx: Pick<LinearContext, 'projects' | 'cycles' | 'people'> | null = tracker
    ? ((await tracker.issues.planning?.()) ?? null)
    : key
      ? await teamContext(entry, key)
      : null;
  if (key && !ctx) log.info(`reuniones: R-${n}: Linear no tiene issues de ${entry.productRepo}, sin proyectos ni ciclos`);
  // Once per proposal: the meeting's number and the proposal's id.
  const once = (id: string) => `meeting:R-${n}:${id}`;
  // The tracker's open issues, by key, for the comments: read once.
  let open: Map<string, ExternalRef> | undefined;
  const openRef = async (issueKey: string) => {
    open ??= new Map((await tracker!.issues.openWorks({ first: 250, project: { repo: entry.productRepo } })).map((w) => [w.key, w.ref]));
    const ref = open.get(issueKey);
    if (!ref) throw new Error(`${issueKey} ya no está abierto.`);
    return ref;
  };
  const results: Record<string, ProposalResult> = { ...meeting.results };
  let created = 0;
  let failed = 0;
  let queued = false;
  const footer = origin(meeting, session.login);
  // GitHub Issues as the person: read once, when the first write needs it.
  let asPerson: Promise<GithubAs> | undefined;
  const github = () => (asPerson ??= githubAs(entry.productRepo, session.login));

  const keep = async (id: string, result: ProposalOutcome) => {
    const full = { ...result, by: session.login, at: new Date().toISOString() } as ProposalResult;
    results[id] = full;
    if (full.ok) created += 1;
    else failed += 1;
    await updateMeeting(n, (m) => {
      (m.results ??= {})[id] = full;
    });
  };

  // One proposal: done before, nothing; else `fn`, and its outcome kept. A
  // GitHub account not connected, or one GitHub no longer takes
  // (unauthorized), stops everything (the page asks to connect it).
  const each = async (id: string, fn: () => Promise<ProposalOutcome>) => {
    if (!chosen.has(id) || results[id]?.ok) return;
    try {
      await keep(id, await fn());
    } catch (error) {
      if (isIntegrationError(error, 'unauthorized')) throw error;
      log.error(`reuniones: R-${n}: no se pudo crear ${id}`, error);
      await keep(id, { ok: false, error: errorText(error) });
    }
  };

  const issue = async (proposal: ProposedIssue, projectId: string | undefined) => {
    const choice = chosen.get(proposal.id)!;
    const cycle = cycleId(ctx, choice.cycle ?? proposal.cycle);
    if (tracker) {
      const made = await tracker.issues.create(
        {
          title: choice.title ?? proposal.title,
          body: `${choice.body ?? proposal.body}\n\n${footer}`,
          project: { repo: entry.productRepo },
          ...(tracker.issues.capabilities.planning && projectId ? { projectId } : {}),
          ...(tracker.issues.capabilities.planning && cycle ? { cycleId: cycle } : {}),
        },
        once(proposal.id),
      );
      return { ok: true as const, url: made.url, key: made.key };
    }
    const { github: gh, as } = await github();
    const made = await gh.issues.createAs(
      { title: choice.title ?? proposal.title, body: `${choice.body ?? proposal.body}\n\n${footer}`, project: gh.project },
      as,
    );
    const number = numberOf(made.key);
    if (projectId || cycle) {
      await queueLinearAssignment({ number, ...(projectId ? { projectId } : {}), ...(cycle ? { cycleId: cycle } : {}) });
      queued = true;
    }
    return { ok: true as const, url: made.url, number };
  };

  for (const project of p.projects) {
    await each(project.id, async () => {
      const createIn = tracker?.issues.createProject?.bind(tracker.issues);
      if (!ctx || (!key && !createIn)) throw new Error('El repositorio no usa Linear: no se pueden crear proyectos.');
      const choice = chosen.get(project.id)!;
      const leadName = choice.lead ?? project.lead;
      const lead = leadName ? ctx.people.find((x) => x.name === leadName) : undefined;
      const description = choice.body ?? project.description;
      if (createIn) {
        const made = await createIn(
          { name: choice.title ?? project.name, description, content: `${description}\n\n${footer}`, ...(lead ? { leadId: lead.id } : {}) },
          once(project.id),
        );
        return { ok: true, url: made.url, projectId: made.id };
      }
      const made = await createProject(key!, {
        name: choice.title ?? project.name,
        description,
        content: `${description}\n\n${footer}`,
        teamId: (ctx as LinearContext).teamId,
        ...(lead ? { leadId: lead.id } : {}),
      });
      return { ok: true, url: made.url, projectId: made.id };
    });
    const made = results[project.id];
    for (const kid of project.issues) {
      await each(kid.id, async () => {
        if (!made?.ok || !made.projectId) throw new Error('Su proyecto no se creó.');
        return issue(kid, made.projectId);
      });
    }
  }
  for (const loose of p.issues) {
    await each(loose.id, async () => {
      const name = chosen.get(loose.id)!.project ?? loose.project;
      const projectId = name ? ctx?.projects.find((x) => x.name === name)?.id : undefined;
      if (name && !projectId) throw new Error(`No existe el proyecto "${name}" en Linear.`);
      return issue(loose, projectId);
    });
  }
  for (const comment of p.comments) {
    await each(comment.id, async () => {
      const choice = chosen.get(comment.id)!;
      const cycle = cycleId(ctx, choice.cycle ?? comment.cycle);
      const body = `${choice.body ?? comment.body}\n\n${footer}`;
      if (tracker) {
        if (typeof comment.issue === 'number') throw new Error(`#${comment.issue} no es un issue de la integración de issues del workspace.`);
        const ref = await openRef(comment.issue);
        const posted = await tracker.issues.comment(ref, body, once(comment.id));
        if (cycle && tracker.issues.setCycle) await tracker.issues.setCycle(ref, cycle);
        return { ok: true, url: posted.url ?? ref.url ?? '', key: comment.issue };
      }
      if (typeof comment.issue !== 'number') throw new Error(`${comment.issue} no es un issue de GitHub.`);
      const { github: gh, as } = await github();
      const ref = gh.ref(comment.issue);
      const posted = await gh.issues.commentAs(ref, body, as);
      if (cycle) {
        await queueLinearAssignment({ number: comment.issue, cycleId: cycle });
        queued = true;
      }
      return { ok: true, url: posted.url ?? '', number: comment.issue };
    });
  }
  if (queued) applyLinearSoon(entry);

  const done = choices.every((c) => results[c.id]?.ok);
  const updated = await updateMeeting(n, (m) => {
    if (done) m.status = 'done';
    addEvent(m, { kind: 'approved', by: session.login, created, failed });
    return m;
  });
  log.info(`reuniones: R-${n}: ${session.login} aprobó; ${created} creados, ${failed} fallaron`);
  return { created, failed, status: updated.status };
}

// Someone sets the whole meeting aside: nothing is created.
export async function discardMeeting(n: number, login: string): Promise<void> {
  const ok = await updateMeeting(n, (m) => {
    if (m.status !== 'review' && m.status !== 'empty' && m.status !== 'failed') return false;
    // What was already created stays created: only what's left is set aside.
    m.status = 'discarded';
    addEvent(m, { kind: 'discarded', by: login });
    return true;
  });
  if (!ok) throw new ApproveError('Esa reunión ya no se puede descartar.', { status: 409 });
}
