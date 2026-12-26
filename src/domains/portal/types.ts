// size: keep — declarativo: solo los tipos que comparte el portal (#824).
import type { ScopeReading, TechnicalProposal } from '@platform/agents/scope.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Mail } from '@platform/notify/notifier.js';
import type { HttpBindings } from '@hono/node-server';
import type { MailTopic, PortalUser } from '@domains/access/types.js';
import type { TeamNotes } from '@domains/runtime/types.js';

export type {
  DevAnswer,
  DevDecisionKind,
  Priority,
  PriorityImpact,
  RequestEvent,
  RequestRecord,
  RequestStatus,
  RequestWork,
} from '@domains/model/requests/types.js';
import type { DevAnswer, DevDecisionKind, Priority, RequestEvent, RequestRecord, RequestStatus, RequestWork } from '@domains/model/requests/types.js';

// The shape of a portal request (requests.ts): its status, its messages,
// its prototypes and reproductions, and what happened to it.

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
  // The person stopped ronin there (#1467): a mark, without a text.
  stopped?: true;
  // The person's correction to that summary.
  correction?: true;
  // A change asked live over the prototype (#1467), or ronin's answer to it.
  live?: LiveChange;
  // Requests that already exist like what they wrote (#1467), as ronin found
  // them: a list to look at, or to say whether it's one of them.
  similar?: SimilarRef[];
  at: string;
}

export interface SimilarRef {
  number: number;
  title: string;
}

// A question of the interview (#225), as the agent wrote it: one option,
// several, or free text. Options questions may offer "Otra" (free text) and
// always offer "No sé": the team decides.
export interface InterviewQuestion {
  id: string;
  kind: 'one' | 'many' | 'text';
  text: string;
  // A word or two for its step, where the questions go one by one (#1467).
  header?: string;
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

// `status`: only in the person's, what became of it. `version`: only in
// ronin's answer, the one it left; without it, nothing changed.
export interface LiveChange {
  round: number;
  pick?: { label: string; selector?: string };
  status?: 'queued' | 'working' | 'done' | 'failed';
  version?: number;
}

export interface Prototype {
  round: number;
  // The fast one (#1467): a page in HTML and CSS under proto/, its version,
  // and what ronin proposed and planned with it, to go back to when the
  // next round isn't made.
  html?: string;
  version?: number;
  proposed?: { verdict: Verdict; technical?: PortalRequest['technical'] };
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

// What the model keeps of it (RequestRecord), and what only the portal reads.
export interface PortalRequest extends RequestRecord {
  number: number;
  userId: string;
  repo: string;
  app: string;
  // Asked in the dashboard, with the role Pedidos (#1467): it goes on there
  // to its end, with the fast prototype. Without it, in the portal.
  inDashboard?: true;
  // Only a conversation so far (#1467): what's written in the dashboard's
  // chat is one until something is asked. Not in the lists nor in the day's limit.
  talk?: true;
  // Who else wants to know when it reaches the application (#1467), by account.
  followers?: string[];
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
  // A big one done without a spec (#1467): who chose it, and when.
  direct?: { by: string; at: string };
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
  worker?: { pid: number; mark?: string | null; since: string };
  // The agent's session that reads it (#841): the next read resumes it,
  // told only what came after the first `seen` messages.
  agent?: { session: string; seen: number };
  // Moves on each time the person writes, stops ronin or takes a message
  // back in the dashboard (#1467): what a worker began before is out of date (turn.ts).
  turn?: number;
  // The last message sent there, which can be taken back for a moment
  // (HOLD_MS), and the status it found; null, it opened the request.
  held?: { message: number; at: string; before: RequestStatus | null };
  // Opened and taken back at once: it was never asked, and no list has it.
  withdrawn?: true;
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

// Who asks, when the listener already knows: the dashboard's, by its own
// session (#1467). Without it, by the portal's cookie (http.ts).
export type PersonEnv = { Bindings: HttpBindings & { person?: PortalUser } };

export interface PortalAdminContext {
  // PORTAL_URL; empty while the portal isn't configured.
  url: string;
  enabled: boolean;
  dailyLimit: number;
  // The dashboard's address, and whether the role Pedidos can be given (#1467).
  dashboardUrl: string;
  requestsInDashboard: boolean;
  entries: RepoEntry[];
  admin: string;
  send?: Send;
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
  // Being worked at once, before starting another in the dashboard (#1467).
  atOnceLimit: number;
}

export interface PortalDeps {
  // Whose requests are asked in the dashboard (#1467).
  inDashboard?: true;
  // What ronin is doing with one now, for its page (doing.ts).
  doing?: (n: number) => string[];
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

export type Send = (mail: Mail, fromName: string) => Promise<void>;

// A diff's files and their lines added and removed, and the areas they
// touch: a monorepo's apps or packages by name ("api", "backoffice"),
// otherwise the top folder.
export interface PatchScope {
  files: Array<{ path: string; add: number; del: number }>;
  areas: string[];
  add: number;
  del: number;
}
