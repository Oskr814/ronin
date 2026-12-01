// size: keep — declarativo: solo los tipos que comparte el portal (#824).
import type { ScopeReading, TechnicalProposal } from '@platform/agents/scope.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Learned } from '@domains/knowledge/types.js';
import type { Mail } from '@platform/notify/notifier.js';

// The shape of a portal request (requests.ts): its status, its messages,
// its prototypes and reproductions, and what happened to it.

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

export interface PortalMessage {
  id: number;
  // 'team': someone of the dev team, from the tablero (#353): `by` is their
  // GitHub login (the person sees «Equipo de desarrollo»).
  from: 'person' | 'ronin' | 'team';
  by?: string;
  // The person's answer to the team, which ronin doesn't read.
  to?: 'team';
  text: string;
  // File names under img/.
  images: string[];
  // One per image, for a prototype's ("Antes: …", "Después: …").
  captions?: string[];
  // The interview (#225): ronin's questions; the person's answers (the
  // text, then, is their optional note); ronin's summary of what it
  // understood; or the person sending it on without answering or
  // confirming it.
  questions?: InterviewQuestion[];
  answers?: InterviewAnswer[];
  understood?: Understood;
  skipped?: true;
  confirmed?: true;
  // The person's correction to that summary.
  correction?: true;
  at: string;
}

// A question of the interview (#225), as the agent wrote it: one option,
// several, or free text. Options questions may offer "Otra" (free text) and
// always offer "No sé": the team decides.
export interface InterviewQuestion {
  id: string;
  kind: 'one' | 'many' | 'text';
  text: string;
  // Why it asks, or what it's about, in a line.
  help?: string;
  options?: string[];
  other?: boolean;
  optional?: boolean;
  // For a text question: an example of an answer.
  example?: string;
}

// An answer in words, with its question, as the team reads it.
export interface InterviewAnswer {
  id: string;
  question: string;
  answer: string;
  unsure?: true;
}

// What ronin understood after the interview: each decision (topic →
// decision), what's left out, and what the team decides.
export interface Understood {
  decisions: Array<{ topic: string; decision: string }>;
  out: string[];
  team: string[];
}

export interface Prototype {
  round: number;
  // For the team: what the draft changes, technically.
  summary: string;
  // The same in parts, for the dev who decides (#406): none in older ones.
  team?: TeamNotes;
  // The draft's diff, under proto/ (empty when the after is a mockup).
  patch?: string;
  // The script its captures came from (#411), under proto/ too: for the
  // next prototype of the same screen to start from.
  script?: string;
  // The message that shows it.
  messageId: number;
  at: string;
}

export interface Verdict {
  // error: a reported error, to reproduce (#137); once reproduced or not,
  // the team's ('big').
  kind: 'minor' | 'big' | 'error';
  // minor: what changes, in plain words; the prototype's instruction.
  proposal?: string;
  instruction?: string;
  // minor, proposed in words only (#409): the person decides on the
  // proposal, without a prototype.
  prototype?: false;
  // big: why, in plain words.
  reason?: string;
  // For the team: the technical summary (areas, files, risks).
  summary: string;
  // minor: where in the code ronin found it, for the prototype to start
  // from instead of searching again (#411).
  findings?: Findings;
  at: string;
}

// What the read of a request found in the code (#411): the screen, the
// endpoints and the files (with their lines) the change touches.
export interface Findings {
  screen?: string;
  endpoints?: string[];
  files?: Array<{ path: string; lines?: string; note?: string }>;
}

// The test a reproduction wrote: directly on the layer where the error is
// (the API, a function) when ronin knew where, or e2e following the
// person's steps. Red: it fails without the fix; green: it passes with it.
export interface ReproductionTest {
  kind: 'direct' | 'e2e';
  name: string;
  file?: string;
  command?: string;
  red: boolean;
  green: boolean;
  // The tail of its output, without and with the fix.
  redOutput?: string;
  greenOutput?: string;
}

// One try at reproducing a reported error (#137), in the app running from
// the base branch with disposable data.
export interface Reproduction {
  round: number;
  reproduced: boolean;
  // What ronin did in the app, step by step (for the team).
  steps: string[];
  test?: ReproductionTest;
  // The fix ronin tried, when the cause was clear: small (a few hours'
  // work, its test green) or big (it left the fix out, `reason` says why).
  fix?: 'small' | 'big';
  reason?: string;
  // For the team: the cause, the files involved and the risks; or, not
  // reproduced, what ronin suspects.
  summary: string;
  // The same in parts, for the dev who decides (#406).
  team?: TeamNotes;
  // Its diff, under proto/: the test, and the fix when it made one.
  patch?: string;
  // The message that told the person.
  messageId: number;
  at: string;
}

// A reported error: the steps to reproduce it as ronin understood them, and
// its tries.
export interface BugReport {
  steps: string;
  reproductions: Reproduction[];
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
    | { kind: 'waiting'; for: 'prototype-lock' }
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

export interface PortalRequest {
  number: number;
  userId: string;
  repo: string;
  app: string;
  title: string;
  status: RequestStatus;
  messages: PortalMessage[];
  // How many times ronin asked something, to stop asking at some point.
  questions: number;
  verdict?: Verdict;
  prototypes?: Prototype[];
  // Small changes proposed in words only, without a prototype (#409).
  proposals?: number;
  // A reported error (#137), from the moment ronin read it as one.
  bug?: BugReport;
  // The interview (#225): rounds of questions asked, corrections to the
  // summary, and how it went to the team.
  interview?: { rounds: number; corrections: number; skipped?: true; confirmed?: true };
  // When the person approved the prototype or turned it down.
  decision?: { kind: 'approved' | 'rejected'; at: string };
  // Marked prioritario approving it.
  priority?: Priority;
  // What a dev decided while it was 'awaiting-dev' (#353): who and when, the
  // reason given not doing it, what they answered and noted approving it,
  // and — deploying it — their GitHub token,
  // sealed (dev-decision.ts), until ronin approves the PR as them.
  devDecision?: {
    kind: DevDecisionKind;
    by: string;
    at: string;
    reason?: string;
    answers?: DevAnswer[];
    note?: string;
    token?: string;
    approach?: string;
    // Decided by ronin itself, by the level of its app and scope (#739).
    autonomy?: 'tacit' | 'free';
  };
  // Going on without a dev (#739): the head the gates last passed or failed
  // on, why not, until when a tacit one waits for someone to stop it, the
  // head ronin approved, and whether someone stopped it.
  autonomy?: { gatedSha?: string; reasons?: string[]; until?: string; approvedSha?: string; stopped?: string };
  // In shadow (#739): whether ronin would have let it go, and, once a dev
  // decided, whether they agreed.
  // `points`: what ronin left for the dev to answer before approving; with
  // any, it wouldn't go alone, and a dev approving it agrees, answered or not.
  shadow?: { scope: string; wouldRelease: boolean; at: string; agreed?: boolean; points?: number };
  // What ronin plans to touch, from its last reading (#739), with the scope
  // the rules gave it: shown to the dev who decides, and compared with the
  // diff once there is one.
  technical?: { proposal: TechnicalProposal; estimate: ScopeReading; at: string };
  // Every time a dev chose to do it another way (#739), oldest first: the
  // last one is what ronin's proposals start from from then on.
  redirects?: Array<{ approach: string; by: string; at: string; roundsBefore: number }>;
  // The issue it became in the product repo (approved: for ronin; big: for
  // the team), and an approved one's PR once ronin opened it.
  issue?: { number: number; url: string };
  // The work it became when the repo's issues are in another tracker
  // (Linear, #501 B7d), instead of `issue`: the model's work, its key
  // (ENG-12), its URL and its ref there.
  work?: RequestWork;
  pr?: number;
  // The worker reading it while 'thinking', drawing the prototype while
  // 'minor', reproducing it while 'reproducing', or opening its issue once 'approved' or 'big', so the tick can
  // tell one that died (and start another).
  worker?: { pid: number; since: string };
  events?: RequestEvent[];
  // The release its change went out in, once its workflow deployed it (#158).
  deployed?: { tag: string; at: string };
  // Why the team closed it, as written when closing its PR from the
  // tablero: the same words go to the person when its issue closes.
  closeNote?: { text: string; by: string; at: string };
  // When the person answered the team, until someone of the team opens it
  // or writes back (#353): Pendientes shows «La persona respondió».
  personReplied?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RequestWork {
  id: string;
  key: string;
  url: string;
  ref: ExternalRef;
}

export interface PortalGrant {
  // productRepo, and an app of its `portal.apps` in repos.json.
  repo: string;
  app: string;
}

export interface PortalUser {
  id: string;
  email: string;
  name: string;
  // The dashboard's login it enters as (#617): its key in the team, the
  // admins and everything the dashboard says who did. For whoever entered
  // with GitHub before, their GitHub login. Absent: a portal account only.
  login?: string;
  // Absent until the person sets it from their invitation.
  passwordHash?: string;
  grants: PortalGrant[];
  // Requests per day; absent, PORTAL_DAILY_LIMIT.
  dailyLimit?: number;
  disabled: boolean;
  // Every session cookie carries it; changing the password or disabling the
  // account bumps it, so every session open until then stops working.
  sessionVersion: number;
  link?: { tokenHash: string; kind: LinkKind; expiresAt: string };
  createdAt: string;
  // The dashboard login of the admin who created it.
  createdBy: string;
  lastLoginAt?: string;
  // When they last opened Novedades (#462): what came out since is new to them.
  updatesSeenAt?: string;
  // The emails about their requests they chose (#461); what's absent is
  // MAIL_DEFAULTS.
  mails?: Partial<MailPrefs>;
}

// The person's emails about their requests, in three groups (#461): when
// ronin or the team asks or writes them something, the request's other
// news, and when it's live in the app. The account's own (invitation,
// password) always go.
export type MailTopic = 'answer' | 'updates' | 'deployed';

export type MailPrefs = Record<MailTopic, boolean>;

export type LinkKind = 'invite' | 'reset';

export interface UserFields {
  name: string;
  grants: PortalGrant[];
  dailyLimit?: number | null;
}

export interface PortalAdminContext {
  // PORTAL_URL; empty while the portal isn't configured.
  url: string;
  enabled: boolean;
  dailyLimit: number;
  entries: RepoEntry[];
  admin: string;
  send?: Send;
}

// A shot ready to deliver: always an image file (an HTML after is rendered),
// still inside the run's output dir.
export interface PrototypeShot {
  path: string;
  nota?: string;
  viewport: 'desktop' | 'mobile';
}

export interface PrototypeDraft {
  appName: string;
  resumen: string;
  // The same for the dev who decides, in parts (#406).
  team?: TeamNotes;
  // What the agent wrote for whoever asked, when the task asks for it (the
  // request portal).
  mensaje?: string;
  antes: PrototypeShot[];
  despues: PrototypeShot[];
  patch: string;
  // The script its captures came from (#411), when it wrote one.
  script?: string;
  // What it learned about the app, for its bitácora (#412).
  learned?: Learned;
}

// What every task run on the app gets, from runOnApp.
export interface PrototypeTaskBase extends RunningApp {
  checkoutDir: string;
  // With a diff to start from: whether it applied (false: the base moved
  // and it no longer does, so the run starts from the base).
  startedFrom?: { applied: boolean };
  outputPath: string;
  mcpConfigPath: string;
  // The captures from a script (#411): the command that runs one, to which
  // the agent adds its script and the phase, and where it writes it.
  shots: { command: string; scriptPath: string };
}

// What a run on the app left, for whoever reads its result: while it lasts,
// its output dir and checkout still exist.
export interface AppRun {
  appName: string;
  dir: string;
  outDir: string;
  outputPath: string;
  // What the app's own startup changed, left out of the diff.
  generated: string[];
  // The draft the agent left in the checkout, as a diff (draftDiff).
  diff: () => Promise<string>;
  // A screenshot or an HTML file the agent named, as an image file.
  shot: (path: string, name: string) => Promise<{ path: string; viewport: 'desktop' | 'mobile' }>;
  // The script of captures the agent left (#411), if any.
  script: () => Promise<string | undefined>;
}

export interface PortalApp {
  repo: string;
  // The repo's owner as the portal shows it ("Northwind").
  org: string;
  app: string;
  name: string;
  description?: string;
}

export interface PortalConfig {
  url: string;
  sessionSecret: string;
  sessionDays: number;
  // Requests per person per day, unless their account sets its own.
  dailyLimit: number;
  // Of those, the ones they may approve as prioritario per day.
  priorityDailyLimit: number;
}

export interface PortalDeps {
  entries: () => Promise<RepoEntry[]>;
  send?: Send;
  // Starts the worker that reads a request (domains/portal/launch.ts).
  launch?: (n: number) => Promise<void>;
}

export interface ImageUpload {
  ext: 'png' | 'jpg' | 'webp' | 'gif';
  data: Buffer;
}

// An email to the person about their request, with the group it belongs to:
// it's sent only if they keep that group on (#461, accounts.ts's mailPrefs).
export type PersonMail = Mail & { topic: MailTopic };

export interface Precedent {
  number: number;
  title: string;
  outcome: 'declined' | 'resolved' | 'redirected';
  reason?: string;
  at: string;
}

export interface PrototypeBrowser {
  // The MCP server's name, e.g. "admin-desktop".
  server: string;
  role: string;
  viewport: 'desktop' | 'mobile';
  notes?: string;
}

// The app a task runs on (app-run.ts's runOnApp).
export interface RunningApp {
  appName: string;
  appPath: string;
  outDir: string;
  baseUrl: string;
  homePath: string;
  browsers: PrototypeBrowser[];
}

export type Send = (mail: Mail, fromName: string) => Promise<void>;

export interface TeamNotes {
  changes: string[];
  tests: Array<{ ok: boolean; text: string }>;
  decide: string[];
  risks: string[];
}

// A diff's files and their lines added and removed, and the areas they
// touch: a monorepo's apps or packages by name ("api", "backoffice"),
// otherwise the top folder.
export interface PatchScope {
  files: Array<{ path: string; add: number; del: number }>;
  areas: string[];
  add: number;
  del: number;
}
