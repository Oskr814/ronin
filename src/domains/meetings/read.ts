import { join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { isQuotaWait, logQuotaWait } from '@platform/quotas/gate.js';
import { config } from '@platform/config/config.js';
import { linearKey, teamContext } from '@platform/linear/linear-api.js';
import type { Planning } from '@platform/integrations/contract/issues.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { log } from '@platform/logger.js';
import { sendMail } from '@platform/notify/notifier.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { removeWorktreeDir } from '@platform/git/worktree.js';
import { teamTo } from '@platform/notify/notifications.js';
import { MEETINGS_FROM_NAME, meetingMail } from './mail.js';
import { addEvent, addMessage, errorLine, getMeeting, listMeetings, noteEvent, noteLines, readNotes, updateMeeting } from './meetings.js';
import { resumable } from '@platform/agents/conversation/session.js';
import { SESSION_KIND } from './sessions.js';
import type { Meeting } from './types.js';
import { meetingTask } from './prompts.js';
import { parseProposals, proposalCount } from './proposals.js';
import { host } from '@platform/host/host.js';

// ronin reads a meeting's notes (#62) against what already exists — the
// repo's open issues and code, its Linear projects and cycles, what other
// meetings proposed — and proposes the work that comes out of them. A
// read-only agent proposes; nothing is created until someone approves it on
// the dashboard.

// A detached checkout of the base branch, of its own: it leaves no branch
// behind, and two meetings never share one.
async function checkout(n: number): Promise<string> {
  const repo = activeRepo();
  const dir = join(repo.worktreeBasePath, `meeting-R-${n}`);
  if (await host().fs.exists(dir)) await removeWorktreeDir(dir, 'meeting');
  await host().fs.mkdir(repo.worktreeBasePath, { recursive: true });
  await host()
    .exec('git', ['fetch', 'origin'], { cwd: repo.productRepoPath })
    .catch(() => {});
  await host().exec('git', ['worktree', 'add', '--detach', dir, repo.worktreeBaseRef ?? config.worktreeBaseRef], { cwd: repo.productRepoPath });
  return dir;
}

// An open issue as the agent reads it: by its number in GitHub, or by its
// key in another tracker (ENG-12).
interface OpenIssue {
  issue: number | string;
  title: string;
}

// The open issues and the planning (projects, cycles, people) the notes are
// read against, from the repo's issues integration, through the issues
// contract (#970): its workspace's tracker, or the installation's GitHub
// without one. GitHub Issues' by their number, another's (#501, B7f) by
// their key, with its planning. With GitHub Issues, the planning is Linear's
// team when the repo has a key. Failing to read the planning fails the
// reading, since without it ronin would propose projects that may exist.
// Without any issues integration, no open issues.
async function openAndPlanning(): Promise<{ openIssues: OpenIssue[]; linear: Planning | null }> {
  const repo = activeRepo();
  const tracker = await issuesOf(repo.productRepo).catch((error: unknown) => {
    if (isIntegrationError(error, 'not_found')) return null;
    throw error;
  });
  const github = !tracker || tracker.integration === 'github';
  const key = github ? linearKey(repo) : null;
  const [open, planning] = await Promise.all([
    tracker ? tracker.issues.openWorks({ first: github ? GITHUB_OPEN_MAX : OPEN_MAX, project: tracker.project }) : Promise.resolve([]),
    github ? (key ? teamContext(repo, key) : Promise.resolve(null)) : tracker.issues.planning ? tracker.issues.planning() : Promise.resolve(null),
  ]);

  return { openIssues: open.map((w) => ({ issue: github ? githubNumber(w.key) : w.key, title: w.title })), linear: planning };
}

// GitHub's key (owner/repo#12) as the number the agent and the approval use.
function githubNumber(key: string): number | string {
  const match = /#(\d+)$/.exec(key);

  return match ? Number(match[1]) : key;
}

// How many of the tracker's open issues the agent reads: GitHub's, as many
// as it read before the contract.
const OPEN_MAX = 150;
const GITHUB_OPEN_MAX = 500;

async function context(meeting: Meeting) {
  const [{ openIssues, linear }, others] = await Promise.all([openAndPlanning(), listMeetings()]);
  const pending = others
    .filter((m) => m.repo === meeting.repo && m.number !== meeting.number && m.status === 'review' && m.proposals)
    .map((m) => ({
      meeting: `R-${m.number}`,
      projects: m.proposals!.projects.map((p) => ({ name: p.name, issues: p.issues.map((i) => i.title) })),
      issues: m.proposals!.issues.map((i) => i.title),
      comments: m.proposals!.comments.map((c) => (typeof c.issue === 'number' ? `#${c.issue}` : c.issue)),
    }));
  return { openIssues, linear, pending };
}

async function notifyTeam(meeting: Meeting): Promise<void> {
  let ok = true;
  try {
    await sendMail(meetingMail(meeting, await teamTo('reunion'), config.dashboard.url), MEETINGS_FROM_NAME);
  } catch (error) {
    ok = false;
    log.error(`reuniones: no se pudo enviar el correo de R-${meeting.number}`, error);
  }
  await noteEvent(meeting.number, { kind: 'mail', ok });
}

// Inside withActiveRepo, for a meeting that's 'pending' or 'reading' (a
// worker that died midway). Never throws: a failure leaves it 'failed', for
// someone to ask again.
export async function readMeeting(n: number): Promise<void> {
  const meeting = await getMeeting(n);
  if (!meeting || !(meeting.status === 'pending' || meeting.status === 'reading')) return;
  const outDir = join(activeRepo().worktreeBasePath, `meeting-read-R-${n}-out`);
  let dir: string | undefined;
  try {
    await updateMeeting(n, (m) => {
      m.status = 'reading';
    });
    await host().fs.rm(outDir, { recursive: true, force: true });
    // Right under the worktrees, not in a folder of its own: the agent's
    // user gets this one (agent-task.ts's handOutput), and couldn't get
    // through a parent only root can open.
    await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
    await host().fs.mkdir(outDir, { mode: 0o700 });
    const lines = noteLines(await readNotes(n));
    const notesPath = join(outDir, 'notes.txt');
    await host().fs.writeFile(notesPath, lines.map((line, i) => `[${i + 1}] ${line}`).join('\n'), { mode: 0o600 });
    const ctx = await context(meeting);
    const contextPath = join(outDir, 'context.json');
    await host().fs.writeFile(
      contextPath,
      JSON.stringify(
        {
          openIssues: ctx.openIssues.map((i) => (typeof i.issue === 'number' ? { number: i.issue, title: i.title } : { key: i.issue, title: i.title })),
          ...(ctx.linear
            ? {
                linear: {
                  projects: ctx.linear.projects.map(({ id: _id, ...p }) => p),
                  cycles: ctx.linear.cycles.map(({ id: _id, ...c }) => c),
                  people: ctx.linear.people.map((p) => p.name),
                },
              }
            : {}),
          pending: ctx.pending,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    dir = await checkout(n);
    const outputPath = join(outDir, 'result.json');
    // The agent that read it before goes on (#841), told only what the team
    // asked since; without its session, a full read with all of it.
    const { kept, dir: sessionDir } = await resumable(SESSION_KIND, n, meeting.agent);
    const messages = meeting.messages ?? [];
    const asked = messages.slice(kept?.seen ?? 0).filter((m) => m.from === 'person');
    const previousPath = join(outDir, 'previous.json');
    if (asked.length && !kept && meeting.proposals) await host().fs.writeFile(previousPath, JSON.stringify(meeting.proposals, null, 2), { mode: 0o600 });
    let session: string | undefined;
    await runAgentTask(
      meetingTask({
        type: 'meeting-read',
        meetingNumber: n,
        title: meeting.title,
        checkoutDir: dir,
        notesPath,
        contextPath,
        outputPath,
        linear: Boolean(ctx.linear),
        ...(asked.length
          ? { adjust: asked.map((m) => ({ by: m.by ?? 'alguien del equipo', text: m.text })), resumed: kept !== null, ...(kept ? {} : { previousPath }) }
          : {}),
        session: {
          resume: kept?.session ?? null,
          dir: sessionDir,
          onSession: async (id) => {
            session = id;
          },
        },
      }),
    );
    const parsed = parseProposals(await host().fs.readFile(outputPath, 'utf8'), {
      lines: lines.length,
      openIssues: new Map(ctx.openIssues.map((i) => [i.issue, i.title])),
      linear: ctx.linear ? { projects: ctx.linear.projects.map((p) => p.name), people: ctx.linear.people.map((p) => p.name) } : null,
    });
    if (parsed.dropped.length) log.info(`reuniones: R-${n}: quedaron fuera ${parsed.dropped.join('; ')}`);
    const { dropped: _dropped, reply, ...proposals } = parsed;
    const updated = await updateMeeting(n, (m) => {
      m.proposals = { ...proposals, at: new Date().toISOString() };
      if (asked.length) addMessage(m, { from: 'ronin', text: reply || 'Ajusté lo propuesto.' });
      if (session) m.agent = { session, seen: m.messages?.length ?? 0 };
      m.status = proposalCount(proposals) ? 'review' : 'empty';
      delete m.worker;
      addEvent(m, {
        kind: 'read',
        projects: proposals.projects.length,
        issues: proposals.issues.length + proposals.projects.reduce((sum, p) => sum + p.issues.length, 0),
        comments: proposals.comments.length,
        discarded: proposals.discarded.length,
      });
      return m;
    });
    log.info(`reuniones: R-${n} → ${updated.status}`);
    // Nothing to review, nothing to tell; an adjustment, to who asked, on its page.
    if (updated.status === 'review' && !asked.length) await notifyTeam(updated);
  } catch (error) {
    // Without quota it isn't a failure: it goes back to wait, and the tick
    // launches it again once the quota is back (#508).
    if (isQuotaWait(error)) {
      logQuotaWait(`reuniones: R-${n}`, error);
      await updateMeeting(n, (m) => {
        m.status = 'pending';
        delete m.worker;
      }).catch((e) => log.error(`reuniones: no se pudo dejar R-${n} esperando la cuota`, e));
      return;
    }
    log.error(`reuniones: no se pudo leer R-${n}`, error);
    await updateMeeting(n, (m) => {
      m.status = 'failed';
      delete m.worker;
      addEvent(m, { kind: 'failed', error: errorLine(error) });
    }).catch((e) => log.error(`reuniones: no se pudo guardar la falla de R-${n}`, e));
  } finally {
    if (dir) await removeWorktreeDir(dir, 'meeting').catch(() => {});
    await host()
      .fs.rm(outDir, { recursive: true, force: true })
      .catch(() => {});
  }
}
