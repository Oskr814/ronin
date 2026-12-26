import type { ExternalRef } from '@platform/integrations/contract/common.js';

// A portal request as the model keeps it (#839): its status, what happened
// to it and the decisions taken on it, the document of portal_requests
// copied into `requests.data` on each change, without the dev's sealed
// token. What Métricas and the autonomy read; the portal's own type
// (PortalRequest, in domains/portal/types.ts) extends it.

export type RequestStatus =
  // ronin is reading it (a worker runs the agent).
  | 'thinking'
  // ronin asked something: it waits for the person.
  | 'asking'
  // A big request (#225): ronin left questions in a form, for the team to
  // get it with its decisions taken; it waits for the person's answers.
  | 'interviewing'
  // After the interview, ronin's summary of what it understood: the person
  // confirms it (to the team, 'big') or corrects it (back to 'thinking').
  | 'confirming'
  // ronin answered without a change to make (a question about the app): the
  // person can write again.
  | 'answered'
  // A small change: ronin proposed it and is drawing the prototype (a
  // worker brings the app up).
  | 'minor'
  // The prototype is on screen: the person approves it, asks for an
  // adjustment (back to 'thinking') or turns it down (to 'big').
  | 'proposed'
  // A reported error (#137): ronin brings the app up to reproduce it, with a
  // test that fails because of it, and tries the fix (a worker,
  // reproduce.ts).
  | 'reproducing'
  // The person approved the prototype, or ronin found a reported error's
  // small fix (#137): a dev decides before ronin makes it (#353) — deploy
  // it, make it with a review, or not do it (devDecide).
  | 'awaiting-dev'
  // A dev approved the prototype the person approved: ronin opens an issue
  // for it and makes the change in a PR, which merges on green CI once a dev
  // approves it (the one who decided, when they chose to deploy it).
  | 'approved'
  // A reported error ronin reproduced with a test that fails, whose small
  // fix turned it green (#137), once a dev approved it (#353): like an
  // approved one, ronin opens an issue for it and makes the fix in a PR.
  // The person approves nothing.
  | 'fixing'
  // Its PR merged: it goes out in the next release.
  | 'done'
  // The team's issue closed as completed…
  | 'resolved'
  // …or as not planned (or an approved one's, without its PR).
  | 'declined'
  // The person cancelled it (cancel.ts).
  | 'cancelled'
  // Too big for the portal, or turned down: the dev team takes it, in an
  // issue of its own.
  | 'big';

// A dev's decision on a request waiting for one (#353): deploy it once its
// PR merges (ronin approves the PR as them), make it with a dev's review
// of the PR, not do it, or do it another way (#739): ronin redoes the
// proposal from the dev's approach and the person sees it again.
export type DevDecisionKind = 'deploy' | 'review' | 'decline' | 'redirect';

// The dev's answer, approving it, to one of what ronin left to decide
// before approving (#413, the prototype's or reproduction's team.decide):
// ronin follows it making the change.
export interface DevAnswer {
  question: string;
  answer: string;
}

// Why the person marked it prioritario, approving it: it stops their work,
// it affects customers, or it has a deadline (the date, YYYY-MM-DD).
export type PriorityImpact = 'blocks' | 'customers' | 'deadline';

// A prioritario: what the person said and when; and, if the team took it
// away, who, why and when. It goes on as a normal request then.
export interface Priority {
  impact: PriorityImpact;
  deadline?: string;
  reason: string;
  at: string;
  removed?: { by: string; reason: string; at: string };
}

// What happened to a request besides its messages (#132): what the
// dashboard shows as its activity. Only appended to, oldest first.
export type RequestEvent = { at: string } &
  // A worker started on it: by the server when the person wrote or
  // decided, or by the tick when the one before died.
  (
    | { kind: 'worker'; by: 'server' | 'tick'; pid: number }
    // Something failed: reading it, a prototype attempt, opening its issue,
    // or the worker itself. The request goes on (asks again, goes to the
    // team, or the tick launches another worker).
    // `code`: an integration's (contract/errors.ts), when it was one.
    | { kind: 'failed'; step: 'classify' | 'prototype' | 'reproduce' | 'worker'; error: string; code?: string }
    // The prototype (or the reproduction) waited for the repo's turn: they
    // share it, each brings the app up.
    // prototype-lock: the per-repo lock before the budget of apps (#898, part 4).
    | { kind: 'waiting'; for: 'app-turn' | 'prototype-lock' }
    // ronin read it and decided (a question or an answer are its messages).
    | { kind: 'classified'; verdict: 'minor' | 'big' | 'error' }
    // A try at reproducing a reported error (#137).
    | { kind: 'reproduced'; round: number; reproduced: boolean; test: 'red' | 'green' | 'none' }
    | { kind: 'decided'; decision: 'approved' | 'rejected' }
    // Approved as prioritario, and the team taking it away.
    | { kind: 'priority'; impact: PriorityImpact }
    | { kind: 'priority-removed'; by: string }
    // A dev's decision before ronin makes it (#353), and, deploying it, their
    // approval left on the PR ronin opened (ok: false when their token no
    // longer worked: the PR waits for an approval).
    | { kind: 'dev-decided'; decision: DevDecisionKind; by: string; approach?: string }
    // A big one the team chose to do without a spec (#1467), its issue delegated.
    | { kind: 'direct'; by: string }
    // What the autonomy of its app and scope did with it (#739).
    | { kind: 'autonomy'; step: 'alone' | 'shadow' | 'window' | 'approved' | 'fallback' | 'stopped'; level?: string; text?: string }
    | { kind: 'pr-approved'; number: number; by: string; ok: boolean }
    // The team and the person writing to each other while the team has it.
    | { kind: 'team-message'; by: string }
    | { kind: 'person-reply' }
    // The interview (#225): a round of questions, its answers, a summary, a
    // correction, or sending it to the team (confirmed, or without answering).
    | { kind: 'interview'; step: 'asked' | 'answered' | 'summary' | 'corrected' | 'confirmed' | 'skipped'; round: number }
    // `muted`: not sent, because the person turned that group off (#461).
    | { kind: 'mail'; to: 'person' | 'team'; subject: string; ok: boolean; muted?: boolean }
    | { kind: 'issue'; number: number; team: boolean }
    // The same, in a tracker other than GitHub Issues (#501, B7d): its key.
    | { kind: 'work'; key: string; team: boolean }
    | { kind: 'pr'; number: number }
    | { kind: 'pr-closed'; number: number }
    // `by`: someone of the team closed it from the tablero (#404).
    | { kind: 'closed'; status: 'done' | 'resolved' | 'declined'; by?: string }
    | { kind: 'cancelled' }
    // Waiting on the person (#404, expire.ts): the reminder they got, and the
    // request cancelled because they didn't answer (or, answered, closed).
    | { kind: 'reminded' }
    | { kind: 'expired'; answered?: true }
    // A release that carries its change (#158): published, and how its
    // workflow ended. Only a deployed one that isn't a pre-release tells the
    // person.
    | { kind: 'deploy'; tag: string; state: 'published' | 'deployed' | 'failed'; prerelease: boolean }
    // Its PR left out of an automatic batch (#353): it doesn't apply onto the
    // last release (`base`), because of `files`, without the PRs in `needs`.
    // Noted once per base: the next batch tries it again.
    | { kind: 'deploy-skipped'; base: string; files: string[]; needs: number[] }
  );

export interface RequestWork {
  id: string;
  key: string;
  url: string;
  ref: ExternalRef;
}

// What the readers of the model take of a request. The messages, the
// prototypes and the reported error, only as far as they look at them.
export interface RequestRecord {
  number: number;
  userId: string;
  repo: string;
  app: string;
  title: string;
  status: RequestStatus;
  messages: Array<{ from: 'person' | 'ronin' | 'team'; by?: string; at: string }>;
  prototypes?: Array<{ at: string }>;
  proposals?: number;
  bug?: object;
  decision?: { kind: 'approved' | 'rejected'; at: string };
  priority?: Priority;
  devDecision?: {
    kind: DevDecisionKind;
    by: string;
    at: string;
    reason?: string;
    answers?: DevAnswer[];
    note?: string;
    approach?: string;
    autonomy?: 'tacit' | 'free';
  };
  direct?: { by: string; at: string };
  shadow?: { scope: string; wouldRelease: boolean; at: string; agreed?: boolean; points?: number };
  redirects?: Array<{ approach: string; by: string; at: string; roundsBefore: number }>;
  issue?: { number: number; url: string };
  work?: RequestWork;
  pr?: number;
  events?: RequestEvent[];
  deployed?: { tag: string; at: string };
  closeNote?: { text: string; by: string; at: string };
  personReplied?: string;
  createdAt: string;
  updatedAt: string;
}
