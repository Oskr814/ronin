import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { seal, unseal } from '@platform/crypto/sealed.js';
import { roninAssignable, roninAssignees } from '@platform/github/assignable.js';
import { addIssueAssignees, commentOnIssue } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { delegateRepoIssue } from '@domains/model/tracker-work.js';
import { modelWrites } from '@domains/model/writes.js';
import { getUser } from './accounts.js';
import { closedReply } from './follow.js';
import { launchPortalWorker } from './launch.js';
import { closedMail } from './mail.js';
import { sendPortalMails } from './notify.js';
import { teamClose } from './team-close.js';
import { askedBy, commentOnRequestWork, modelRequestId } from './tracker.js';
import {
  addEvent,
  addRoninMessage,
  getRequest,
  hasIssue,
  issueName,
  listRequests,
  proposalRounds,
  RequestError,
  updateRequest,
  type DevAnswer,
  type DevDecisionKind,
  type PortalRequest,
} from './requests.js';

// A dev decides a request before ronin makes it (#353): a prototype the
// person approved, or a reported error's small fix (#137), waits in
// 'awaiting-dev' until someone of the team, from its page on the tablero:
//   - deploy: ronin opens the issue and the PR, approves the PR as the dev
//     (follow.ts, with their token sealed here) and merges it on green CI;
//   - review: ronin opens the issue and the PR, which waits for a dev's
//     approval, as before;
//   - decline: the request closes with the reason, which the person gets in
//     those words; no issue.
// Approving it, the dev may answer what ronin left to decide before
// approving (#413), and add a note of their own: both go in its issue, for
// ronin to follow.
// A big one already in the team's issue, without its PR yet, is decided the
// same way, but for redoing a proposal it doesn't have: approved, its issue
// is delegated to ronin (in GitHub or in the tracker) with the note as a
// comment, and it goes on as an approved one; declined, it closes as the
// team closes it (team-close.ts), its issue too.

const MAX_REASON = 2000;
const MAX_ANSWERS = 10;
// What the dev's token is sealed for (platform/crypto/sealed.ts).
const PURPOSE = 'dev-decision';

export interface DevDecisionInput {
  decision: DevDecisionKind;
  // Why not, for the person: required declining it.
  reason?: string;
  // Approving it: the dev's answers, only the answered ones (#413).
  answers?: DevAnswer[];
  // Approving it: what else the dev wants ronin to know, optional.
  note?: string;
  // Doing it another way (#739): the technical approach, required.
  approach?: string;
  // ronin deciding it itself, by its app and scope's level (#739).
  autonomy?: 'tacit' | 'free';
  // Who decides (their GitHub login) and, deploying it, their token.
  by: string;
  token?: string;
}

export function parseDevDecision(body: Record<string, unknown>): Pick<DevDecisionInput, 'decision' | 'reason' | 'answers' | 'note' | 'approach'> {
  const decision = body.decision;
  if (decision !== 'deploy' && decision !== 'review' && decision !== 'decline' && decision !== 'redirect')
    throw new RequestError('decision: deploy, review, decline o redirect');
  if (decision === 'redirect') {
    const approach = typeof body.approach === 'string' ? body.approach.trim() : '';
    if (!approach) throw new RequestError('Escribe cómo hacerlo: ronin rehace la propuesta desde ahí.');
    if (approach.length > MAX_REASON) throw new RequestError(`El enfoque puede tener hasta ${MAX_REASON} caracteres.`);

    return { decision, approach };
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (decision === 'decline' && !reason) throw new RequestError('Escribe el motivo: le llega a la persona.');
  if (reason.length > MAX_REASON) throw new RequestError(`El motivo puede tener hasta ${MAX_REASON} caracteres.`);
  const answers = decision === 'decline' ? [] : parseAnswers(body.answers);
  const note = decision !== 'decline' && typeof body.note === 'string' ? body.note.trim() : '';
  if (note.length > MAX_REASON) throw new RequestError(`La nota puede tener hasta ${MAX_REASON} caracteres.`);
  return { decision, ...(reason ? { reason } : {}), ...(answers.length ? { answers } : {}), ...(note ? { note } : {}) };
}

function parseAnswers(raw: unknown): DevAnswer[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ANSWERS) throw new RequestError(`answers: hasta ${MAX_ANSWERS} respuestas`);
  return raw.flatMap((a) => {
    const question = typeof a?.question === 'string' ? a.question.trim() : '';
    const answer = typeof a?.answer === 'string' ? a.answer.trim() : '';
    if (!question || !answer) return [];
    if (question.length > MAX_REASON || answer.length > MAX_REASON) throw new RequestError(`Cada respuesta puede tener hasta ${MAX_REASON} caracteres.`);
    return [{ question, answer }];
  });
}

// A big one the team can still decide: in its issue, and nobody opened its PR.
export const decidableBig = (r: Pick<PortalRequest, 'status' | 'issue' | 'work' | 'pr'>) => r.status === 'big' && hasIssue(r) && !r.pr;

const decisionOf = (input: DevDecisionInput, at: Date): NonNullable<PortalRequest['devDecision']> => ({
  kind: input.decision,
  by: input.by,
  at: at.toISOString(),
  ...(input.reason ? { reason: input.reason } : {}),
  ...(input.answers?.length ? { answers: input.answers } : {}),
  ...(input.note ? { note: input.note } : {}),
  ...(input.decision === 'deploy' ? { token: seal(input.token!, config.dashboard.sessionSecret, PURPOSE) } : {}),
  ...(input.approach ? { approach: input.approach } : {}),
  ...(input.autonomy ? { autonomy: input.autonomy } : {}),
});

export async function devDecide(n: number, input: DevDecisionInput, launch = launchPortalWorker): Promise<PortalRequest> {
  if (input.decision === 'deploy' && !input.token) throw new RequestError('Hace falta tu sesión de GitHub para aprobar el pull request a tu nombre.');
  const seen = await getRequest(n);
  if (seen?.status === 'big') return decideBig(seen, input);

  const at = new Date();
  const decided = await updateRequest(n, (r) => {
    if (r.status !== 'awaiting-dev') throw new RequestError('Este pedido ya no espera la decisión del equipo.');
    r.devDecision = decisionOf(input, at);
    // In shadow (#739): did the dev decide what ronin would have?
    if (r.shadow && input.by !== 'ronin')
      r.shadow.agreed = r.shadow.wouldRelease === ((input.decision === 'deploy' || input.decision === 'review') && !input.note && !input.answers?.length);
    addEvent(r, { kind: 'dev-decided', decision: input.decision, by: input.by, ...(input.approach ? { approach: input.approach } : {}) }, at);
    if (input.decision === 'redirect') {
      // Back to ronin, which reads it again from the dev's approach: the
      // person sees the new proposal, and a dev decides again after that.
      r.redirects = [...(r.redirects ?? []), { approach: input.approach!, by: input.by, at: at.toISOString(), roundsBefore: proposalRounds(r) }];
      r.status = 'thinking';
    } else if (input.decision === 'decline') {
      r.status = 'declined';
      r.closeNote = { text: input.reason!, by: input.by, at: at.toISOString() };
      addRoninMessage(r, closedReply('declined', input.reason!), at);
      addEvent(r, { kind: 'closed', status: 'declined' }, at);
    } else r.status = r.bug ? 'fixing' : 'approved';
    return r;
  });
  log.info(`portal: ${input.by} decidió ${input.decision} el pedido P-${n}`);
  if (decided.status === 'declined') {
    const user = await getUser(decided.userId);
    if (user) await sendPortalMails(decided, [closedMail(decided, user, config.portal.url)]);
  } else await launch(n);
  return decided;
}

async function decideBig(seen: PortalRequest, input: DevDecisionInput): Promise<PortalRequest> {
  const n = seen.number;
  if (!decidableBig(seen)) throw new RequestError('Este pedido ya no espera la decisión del equipo.');
  if (input.decision === 'redirect') throw new RequestError('Un pedido grande no tiene una propuesta que rehacer.');
  if (input.decision === 'decline') return teamClose(n, { reason: input.reason!, by: input.by, ...(input.token ? { token: input.token } : {}) });

  const entry = (await loadRepos()).find((e) => e.productRepo === seen.repo);
  if (!entry) throw new RequestError('Este pedido ya no se puede decidir desde aquí.');
  await withActiveRepo(entry, () => delegateBig(seen, input));

  const at = new Date();
  const decided = await updateRequest(n, (r) => {
    if (!decidableBig(r)) throw new RequestError('Este pedido ya no espera la decisión del equipo.');
    r.devDecision = decisionOf(input, at);
    addEvent(r, { kind: 'dev-decided', decision: input.decision, by: input.by }, at);
    r.status = r.bug ? 'fixing' : 'approved';
    return r;
  });
  log.info(`portal: ${input.by} decidió ${input.decision} el pedido grande P-${n}, en ${issueName(decided)}`);

  return decided;
}

// Its issue, handed to ronin: the note first, so ronin reads it when it
// takes it. Once: one someone delegated already stays as it is.
async function delegateBig(r: PortalRequest, input: DevDecisionInput): Promise<void> {
  const note = noteOf(r, input);
  if (r.work) {
    const work = r.work;
    if (note) await commentOnRequestWork(work, askedBy(note, input.by));
    const db = getDb();
    const state = db ? (await db.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirst())?.state : undefined;
    if (state === 'new') await modelWrites('portal').delegate(work.ref, input.by);
    return;
  }

  const number = r.issue!.number;
  if (note) await commentOnIssue(number, askedBy(note, input.by));
  if (roninAssignable()) await addIssueAssignees(number, roninAssignees());
  else {
    const db = getDb();
    const requestId = db ? await modelRequestId(db, r.number) : null;
    await delegateRepoIssue(r.repo, number, { origin: 'request', requestId, options: { portal: r.number }, by: input.by });
  }
}

// What the dev wrote approving it, for its issue.
function noteOf(r: PortalRequest, input: DevDecisionInput): string {
  const answers = (input.answers ?? []).map((a) => `- ${a.question} → ${a.answer}`).join('\n');
  const parts = [input.note ?? '', answers].filter(Boolean);

  return parts.length
    ? `Aprobado para ronin desde el pedido P-${r.number}${input.decision === 'deploy' ? ', para desplegarlo' : ''}:\n\n${parts.join('\n\n')}`
    : '';
}

// The token of the dev who chose to deploy it, while ronin still needs it;
// null once used, or when it doesn't open (another secret).
export const deciderToken = (r: PortalRequest): string | null =>
  r.devDecision?.token ? unseal(r.devDecision.token, config.dashboard.sessionSecret, PURPOSE) : null;

// Used, or useless: it's dropped from the request.
export async function dropDeciderToken(n: number): Promise<void> {
  await updateRequest(n, (r) => {
    if (r.devDecision) delete r.devDecision.token;
  });
}
