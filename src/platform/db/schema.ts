import type { RunFile } from '../agents/run-changes-store.js';
import type { ColumnType, Generated, GeneratedAlways } from 'kysely';
import type { CallAnswer, MachineState, RemoteCall, RemoteEvent, RemoteLaunch, RunEnd } from '../runners/protocol.js';

// The tables, as Kysely sees them (#235, stage 2): one interface per table,
// named as in Postgres. Created by the migrations in ./migrations.
// size: keep — declarativo: un tipo por tabla, en el orden de las migraciones.

// A jsonb column: read as the value, written as its JSON text (pg would send
// a plain string as text, which isn't valid jsonb).
type Json<T> = ColumnType<T, string, string>;
type Stamp = ColumnType<Date, string | undefined, string>;

// Ajustes (platform/config/settings.ts): a value changed from the dashboard, by its key.
export interface SettingsTable {
  key: string;
  value: Json<unknown>;
  updated_by: string;
  updated_at: Stamp;
}

// A task type's own model or effort (Ajustes → Workspaces).
export interface TaskSettingsTable {
  task_type: string;
  model: string | null;
  effort: string | null;
  updated_by: string;
  updated_at: Stamp;
}

// The plan each Claude account paid, as chosen in Ajustes until it came from
// the account itself (#1050): no longer read or written.
export interface ClaudeAccountPlansTable {
  account: string;
  choice: Json<unknown>;
  updated_by: string;
  updated_at: Stamp;
}

// The token each Claude account runs with, sealed (platform/claude/claude-tokens.ts).
export interface ClaudeAccountTokensTable {
  account: string;
  token: string;
  updated_by: string;
  updated_at: Stamp;
}

// Every change made in Ajustes, never rewritten (Ajustes → Registro).
export interface SettingsLogTable {
  id: Generated<string>;
  at: ColumnType<Date, string, never>;
  login: string;
  what: string;
  from_value: string;
  to_value: string;
}

// Despliegues (domains/deploys/store.ts): each release ronin published.
export interface DeploysTable {
  repo: string;
  tag: string;
  prerelease: boolean;
  mode: string;
  base: string | null;
  sha: string;
  url: string;
  changes: Json<unknown>;
  pedidos: number[];
  by: string;
  at: ColumnType<Date, string, string>;
  state: string;
  runs: ColumnType<unknown | null, string | null, string | null>;
  ended_at: ColumnType<Date | null, string | null, string | null>;
  release_error: string | null;
  notified_at: ColumnType<Date | null, string | null, string | null>;
}

// Reuniones (domains/meetings/meetings.ts): each meeting, its record as a document.
export interface MeetingsTable {
  number: number;
  repo: string;
  hash: string;
  status: string;
  data: Json<unknown>;
  created_at: ColumnType<Date, string, string>;
  updated_at: Stamp;
}

// The portal's accounts (domains/access/accounts.ts), each its record as a document.
export interface PortalUsersTable {
  id: string;
  email: string;
  data: Json<unknown>;
  updated_at: Stamp;
}

// Novedades (domains/deploys/novedades/store.ts, #462): each release's entry for the portal, as a document.
export interface PortalUpdatesTable {
  repo: string;
  tag: string;
  data: Json<unknown>;
  updated_at: Stamp;
}

// The portal's requests (domains/portal/requests.ts), each its record as a document.
export interface PortalRequestsTable {
  number: number;
  user_id: string;
  repo: string;
  status: string;
  data: Json<unknown>;
  created_at: ColumnType<Date, string, string>;
  updated_at: ColumnType<Date, string, string>;
}

// The job queue (apps/api/jobs/store.ts).
type MaybeStamp = ColumnType<Date | null, string | null | undefined, string | null>;
export interface JobsTable {
  id: Generated<string>;
  kind: string;
  repo: string | null;
  payload: ColumnType<unknown, string | undefined, string>;
  dedupe_key: string | null;
  status: string;
  created_at: ColumnType<Date, string | undefined, never>;
  run_after: ColumnType<Date, string | undefined, string>;
  started_at: MaybeStamp;
  finished_at: MaybeStamp;
  lease_until: MaybeStamp;
  runner: string | null;
  pid: number | null;
  error: string | null;
}

// The locks on issues and PRs and the agent slots (platform/locks/locks-db.ts).
export interface LocksTable {
  scope: string;
  name: string;
  holder: string;
  host: string;
  pid: number;
  acquired_at: ColumnType<Date, string | undefined, string>;
  lease_until: ColumnType<Date, string, string>;
}

// What's waiting for a slot (platform/locks/locks-db.ts), for the dashboard's queue.
export interface LockWaitsTable {
  id: Generated<string>;
  holder: string;
  kind: string;
  label: string;
  repo: string | null;
  since: ColumnType<Date, string, string>;
  lease_until: ColumnType<Date, string, string>;
  // Waiting for one of the repo's slots, from when and how urgent (#474).
  priority: ColumnType<number, number | undefined, number>;
  turn: MaybeStamp;
}

// The local state of each repo (platform/state/local-state.ts), an entry per row.
export interface RepoStateTable {
  repo: string;
  kind: string;
  key: string;
  value: Json<unknown>;
  updated_at: Stamp;
}

// The index of the agents' runs (platform/agents/runs-store.ts); each transcript stays a file.
type MaybeNum = number | null;
export interface RunsTable {
  run_id: string;
  day: string;
  repo: string;
  task_type: string;
  label: string;
  issue_number: MaybeNum;
  pr_number: MaybeNum;
  // The work it was for (#501, B6b).
  work_id: ColumnType<string | null, string | null | undefined, string | null>;
  portal_request: MaybeNum;
  meeting: MaybeNum;
  slice_index: MaybeNum;
  slice_title: string | null;
  grp: string | null;
  model: string | null;
  effort: string | null;
  // ronin's level (#1137, migration 0107).
  level: ColumnType<string | null, string | null | undefined, string | null>;
  account: string;
  worktree: string;
  host: string | null;
  pid: MaybeNum;
  started_at: ColumnType<Date, string, string>;
  ended_at: ColumnType<Date | null, string | null, string | null>;
  duration_ms: MaybeNum;
  outcome: string | null;
  billing: ColumnType<string | null, string | null | undefined, string | null>;
  error: string | null;
  steps: ColumnType<number, number | undefined, number>;
  last_step: string | null;
  // Who asked to cancel it, and when (#1192).
  cancel_asked_by: ColumnType<string | null, string | null | undefined, string | null>;
  cancel_asked_at: ColumnType<Date | null, string | null | undefined, string | null>;
  updated_at: Stamp;
}

// Each Claude account's last usage measurement (platform/claude/claude-usage.ts)…
export interface ClaudeUsageTable {
  account: string;
  data: Json<unknown>;
  updated_at: Stamp;
}

// …and every one before.
export interface ClaudeUsageHistoryTable {
  id: Generated<string>;
  account: string;
  at: ColumnType<Date, string, string>;
  data: Json<unknown>;
}

// The models of each agent account (#1019, platform/agents/agent-models.ts).
// The plan of each Claude account as Anthropic said it (#1050).
export interface ClaudeAccountProfilesTable {
  account: string;
  plan: string;
  read_at: ColumnType<Date, string, string>;
}

// ronin's levels (#1137) in each agent account: the model and effort of each.
export interface AgentLevelsTable {
  integration: string;
  account: string;
  level: string;
  model: string;
  effort: string | null;
  updated_by: string;
  updated_at: Stamp;
}

// A workspace's exceptions (#1137): a task type that runs with another level
// when an agent runs it. A null level takes away the one ronin gives it.
export interface TaskLevelsTable {
  workspace_id: string;
  integration: string;
  task_type: string;
  level: string | null;
  updated_by: string;
  updated_at: Stamp;
}

export interface AgentModelsTable {
  integration: string;
  account: string;
  models: Json<unknown>;
  measured_at: ColumnType<Date | null, string | null | undefined, string | null>;
  tried_at: ColumnType<Date, string, string>;
  error: ColumnType<string | null, string | null | undefined, string | null>;
  // The ones picked of a gateway's (#1353), null for all; and the ones it had then.
  chosen: ColumnType<unknown, string | null | undefined, string | null>;
  seen: ColumnType<unknown, string | null | undefined, string | null>;
}

// The quota registry (#508): the last state of each quota that isn't a
// Claude account's, by resource (github-api:<login>, actions:<repo>).
export interface QuotasTable {
  resource: string;
  data: Json<unknown>;
  updated_at: Stamp;
}

// What was asked of ronin from the tablero (domains/commands/store.ts, #446).
export interface CommandsTable {
  id: Generated<string>;
  repo: string;
  // An issue or PR of the repo, or a work of the model (#501, B7c): one of the two at least.
  number: ColumnType<number | null, number | null | undefined, number | null>;
  work_id: ColumnType<string | null, string | null | undefined, string | null>;
  kind: string;
  args: ColumnType<unknown, string | undefined, string>;
  requested_by: string;
  dedupe_key: string | null;
  status: string;
  messages: ColumnType<unknown, string | undefined, string>;
  // The first run that answers it, and all of them as they started (0132).
  run_id: string | null;
  run_ids: ColumnType<unknown, string | undefined, string>;
  // What ronin did without an agent for it (0133).
  stages: ColumnType<unknown, string | undefined, string>;
  error: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  started_at: MaybeStamp;
  finished_at: MaybeStamp;
}

// The team's decision on a finding of an exploration PR (domains/knowledge/decisions.ts, #446).
export interface FindingDecisionsTable {
  repo: string;
  pr: number;
  ficha: string;
  decision: string;
  reason: string | null;
  decided_by: string;
  decided_at: ColumnType<Date, string | undefined, string>;
  applied_at: MaybeStamp;
}

// What came of each change ronin made, per merged PR (domains/develop/autonomy/outcomes.ts, #739).
export interface WorkOutcomesTable {
  repo: string;
  pr: number;
  app: string | null;
  source: string;
  request_number: number | null;
  issue_number: number | null;
  estimated_scope: string | null;
  actual_scope: string;
  reasons: ColumnType<unknown, string | undefined, string>;
  deviation: ColumnType<unknown, string | null | undefined, string | null>;
  files: number;
  merged_at: ColumnType<Date, string, string>;
  recorded_at: ColumnType<Date, string | undefined, string>;
  // Whether what people asked of it was read (review_asks); null, merged before that was kept.
  asks_state: ColumnType<string | null, string | null | undefined, string | null>;
}

// What people asked to change on a merged pull request of ronin's, and
// whether its review missed it (domains/review/asks, #1341).
export interface ReviewAsksTable {
  repo: string;
  pr: number;
  n: number;
  kind: string;
  title: ColumnType<string, string | undefined, string>;
  created_at: ColumnType<Date, string | undefined, string>;
}

// The autonomy of each change of a work (domains/develop/autonomy/changes.ts, #839).
// The releases each PR went out in (#838, migration 0060).
export interface ChangeReleasesTable {
  repo: string;
  pr: number;
  tag: string;
  prerelease: boolean;
  state: 'published' | 'deployed' | 'failed';
  at: Stamp;
  ended_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface ChangeAutonomyTable {
  repo: string;
  pr: number;
  issue_number: number | null;
  app: string;
  scope: string;
  level: string;
  would_release: boolean | null;
  agreed: boolean | null;
  gated_sha: string | null;
  reasons: ColumnType<unknown, string | undefined, string>;
  until: ColumnType<Date | null, string | null | undefined, string | null>;
  approved_sha: string | null;
  stopped_at: ColumnType<Date | null, string | null | undefined, string | null>;
  created_at: ColumnType<Date, string | undefined, string>;
}

// How much review each scope of an app needs (domains/develop/autonomy/levels.ts, #739).
export interface AutonomyLevelsTable {
  repo: string;
  app: string;
  scope: string;
  level: string;
  since: ColumnType<Date, string | undefined, string>;
  by: string;
  why: string | null;
  tacit_hours: ColumnType<number | null, number | null | undefined, number | null>;
}

// A workspace's instructions for a skill, every version (platform/agents/skills.ts, #739).
export interface SkillInstructionsTable {
  workspace: string;
  skill: string;
  version: number;
  text: string;
  by: string;
  at: ColumnType<Date, string | undefined, string>;
}

// What the periodic review proposes (domains/develop/autonomy/improve.ts, #739).
export interface ImprovementProposalsTable {
  id: Generated<string>;
  repo: string;
  workspace: string | null;
  kind: string;
  target: string;
  change: string;
  why: string;
  cases: ColumnType<unknown, string | undefined, string>;
  status: ColumnType<string, string | undefined, string>;
  created_at: ColumnType<Date, string | undefined, string>;
  decided_by: string | null;
  decided_at: MaybeStamp;
  result: string | null;
}

// A live edit session on a preview (domains/previews/live-edit/store.ts, #752).
export interface LiveSessionsTable {
  id: string;
  repo: string;
  pr_number: number;
  owner: string;
  status: ColumnType<string, string | undefined, string>;
  outcome: string | null;
  base_sha: string | null;
  head_ref: string | null;
  app_name: string | null;
  preview_url: string | null;
  pid: number | null;
  files: ColumnType<unknown, string | undefined, string>;
  requests: ColumnType<number, number | undefined, number>;
  agent_ms: ColumnType<number, number | undefined, number>;
  commit_sha: string | null;
  error: string | null;
  started_at: ColumnType<Date, string | undefined, string>;
  active_at: ColumnType<Date, string | undefined, string>;
  ended_at: MaybeStamp;
  control_port: number | null;
  control_token: string | null;
  leftover_branch: string | null;
  leftover_sha: string | null;
  leftover_state: string | null;
  close_reason: string | null;
  closed_by: string | null;
}

export interface LiveRequestsTable {
  session_id: string;
  n: number;
  text: string;
  pick: ColumnType<unknown, string | null | undefined, string | null>;
  status: ColumnType<string, string | undefined, string>;
  steps: ColumnType<unknown, string | undefined, string>;
  reply: string | null;
  started_at: ColumnType<Date, string | undefined, string>;
  ended_at: MaybeStamp;
}

// The last version each person was told about (0131, #1357).
export interface SeenVersionsTable {
  login: string;
  version: string;
}

export interface FollowsTable {
  login: string;
  item: string;
  kind: string;
  repo: string;
  title: string;
  created_at: ColumnType<Date, Date | string | undefined, never>;
}

export interface SpecSessionsTable {
  id: string;
  repo: string;
  issue: string;
  issue_number: number | null;
  issue_key: string;
  work_id: string | null;
  item: string;
  app_name: string | null;
  requested_by: string;
  status: ColumnType<string, string | undefined, string>;
  outcome: string | null;
  branch: string;
  base_sha: string | null;
  spec_dir: string;
  checkout: string | null;
  pid: number | null;
  pid_mark: string | null;
  agent_session: string | null;
  files: ColumnType<unknown, string | undefined, string>;
  pr_number: number | null;
  agent_ms: ColumnType<number, number | undefined, number>;
  error: string | null;
  stopped_by: string | null;
  pr_state: string | null;
  pr_requested_by: string | null;
  head_sha: string | null;
  spec_repo: string | null;
  approved_by: string | null;
  approved_at: MaybeStamp;
  plan_state: string | null;
  started_at: ColumnType<Date, string | undefined, string>;
  active_at: ColumnType<Date, string | undefined, string>;
  ended_at: MaybeStamp;
}

export interface SpecMessagesTable {
  session_id: string;
  n: number;
  author: string;
  text: string;
  attachments: ColumnType<unknown, string | undefined, string>;
  status: string;
  steps: ColumnType<unknown, string | undefined, string>;
  suggestions: ColumnType<unknown, string | undefined, string>;
  // Its questions and how many are left for after them (#1219), and what it said between steps.
  questions: ColumnType<unknown, string | undefined, string>;
  later: ColumnType<number, number | undefined, number>;
  said: ColumnType<string, string | undefined, string>;
  changed: ColumnType<unknown, string | undefined, string>;
  created_at: ColumnType<Date, string | undefined, string>;
  ended_at: MaybeStamp;
  // What the page offered who wrote it (#1086): { conversation, actions: [{ action, item }] }.
  offered: ColumnType<unknown, string | null | undefined, string | null>;
}

export interface SpecPrototypesTable {
  session_id: string;
  n: number;
  from_n: number | null;
  instruction: string;
  requested_by: string;
  status: ColumnType<string, string | undefined, string>;
  message: string | null;
  summary: string | null;
  shots: ColumnType<unknown, string | undefined, string>;
  patch: string | null;
  patch_url: string | null;
  error: string | null;
  told: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: ColumnType<Date, string | undefined, string>;
  ended_at: MaybeStamp;
  version: ColumnType<number, number | undefined, number>;
  html: string | null;
}

export interface SpecPrototypeAsksTable {
  id: Generated<string>;
  session_id: string;
  n: number;
  author: string;
  text: string;
  pick: ColumnType<unknown, string | null | undefined, string | null>;
  status: ColumnType<string, string | undefined, string>;
  reply: string | null;
  version: number | null;
  told: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: ColumnType<Date, string | undefined, string>;
  ended_at: MaybeStamp;
}

// The chat with ronin (#1079, domains/chat): an item's conversation, the
// team's, or a person's own in a workspace.
export interface ConversationsTable {
  id: Generated<string>;
  kind: string;
  repo: string | null;
  workspace_id: string | null;
  owner: string | null;
  title: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  active_at: Stamp;
  // A spec's part that closed (0101, #1209): its last message then, and what came of it.
  closed_at: ColumnType<Date | null, string | null | undefined, string | null>;
  closed_n: number | null;
  summary: string | null;
}

// The items that open each one: an issue and its PR, the same.
export interface ConversationItemsTable {
  item: string;
  conversation_id: string;
  kind: string;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface ConversationMessagesTable {
  conversation_id: string;
  n: number;
  client_id: string | null;
  kind: string;
  author: string | null;
  session_login: string | null;
  reply_to: number | null;
  text: string;
  status: string;
  mode: string | null;
  skill: string | null;
  steps: ColumnType<unknown, string | undefined, string>;
  attachments: ColumnType<unknown, string | undefined, string>;
  refs: ColumnType<unknown, string | undefined, string>;
  page_url: string | null;
  card: ColumnType<unknown, string | null | undefined, string | null>;
  event: ColumnType<unknown, string | null | undefined, string | null>;
  visible_to: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  ended_at: MaybeStamp;
  // What the page offered who wrote it (#1081): [{ action, item }].
  offered: ColumnType<unknown, string | null | undefined, string | null>;
  // Until when it waits before ronin reads it (#1356).
  held_until: MaybeStamp;
}

// What ronin asks for from the chat (#1081): done at once or a card.
export interface ChatActionsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: Stamp;
  conversation_id: string;
  message_n: number | null;
  repo: string;
  item: string;
  name: string;
  action: string;
  input: ColumnType<unknown, string | undefined, string>;
  asked_by: string;
  head_sha: string | null;
  card: ColumnType<unknown, string | null | undefined, string | null>;
  status: string;
  decided_by: string | null;
  result: ColumnType<unknown, string | null | undefined, string | null>;
  error: string | null;
  // Asked from a spec's conversation (#1086): its session, and ronin's answer that asked.
  spec_session_id: ColumnType<string | null, string | null | undefined, string | null>;
  spec_message_n: ColumnType<number | null, number | null | undefined, number | null>;
}

// What was asked for in a chat and ronin couldn't do (#1143).
export interface ChatGapsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, string | undefined, never>;
  workspace_id: string | null;
  conversation_id: string | null;
  spec_session_id: string | null;
  item: string | null;
  message_n: number | null;
  login: string;
  asked: string | null;
  why: string;
  would: string | null;
  action: string | null;
  agent: string | null;
  model: string | null;
}

// Each person's session of ronin in a conversation.
export interface ConversationSessionsTable {
  conversation_id: string;
  login: string;
  status: Generated<string>;
  pid: number | null;
  pid_mark: string | null;
  agent: string | null;
  agent_session: string | null;
  checkout: string | null;
  mode: string | null;
  model: string | null;
  effort: string | null;
  // The agent connection chosen (#1302); null, the workspace's default.
  connection_id: string | null;
  context_used: number | null;
  context_window: number | null;
  context_from: Generated<number>;
  told_n: Generated<number>;
  read_n: Generated<number>;
  waiting: ColumnType<unknown, string | null | undefined, string | null>;
  agent_ms: Generated<number>;
  error: string | null;
  active_at: Stamp;
}

export interface LiveTokensTable {
  hash: string;
  session_id: string;
  login: string;
  role: string;
  expires_at: ColumnType<Date, string, string>;
  used_at: MaybeStamp;
}

// A PR presented by ronin, per head (domains/review/present/store.ts, #479), made by its companion (#898).
export interface PrPresentationsTable {
  repo: string;
  pr: number;
  head_sha: string;
  status: string;
  source: string | null;
  data: ColumnType<unknown, string | null | undefined, string | null>;
  error: string | null;
  requested_by: string;
  requested_at: Stamp;
  finished_at: MaybeStamp;
  // Asked for in the chat (#1149, part 3): what to look at above all, and the conversation it was asked in.
  focus: string | null;
  asked_in: string | null;
  // An analysis of the new commits only (#1149, part 4): the head the one before read.
  since: string | null;
}

// A finding anchored to a PR's code (domains/review/findings, #1149): its
// lines, the text of the first one, and whether it's still open.
export interface PrFindingsTable {
  id: Generated<string>;
  repo: string;
  pr: number;
  path: string;
  side: ColumnType<string, string | undefined, string>;
  line_from: number;
  line_to: number;
  snippet: string | null;
  line_text: string;
  kind: string;
  title: string;
  text: string;
  // What the review says of it besides its text: null when it didn't.
  severity: string | null;
  confidence: string | null;
  fix: string | null;
  fix_code: string | null;
  status: ColumnType<string, string | undefined, string>;
  origin: string;
  found_sha: string;
  seen_sha: string;
  fixed_sha: string | null;
  resolved_by: string | null;
  resolved_at: MaybeStamp;
  created_at: Stamp;
  updated_at: Stamp;
  // Added to the chat or talked about (#1149, part 5): a «covered» mark stays shown.
  talked: ColumnType<boolean, boolean | undefined, boolean>;
}

// The answers of the chat that marked a PR's code (#1149, part 5, domains/review/findings/answers.ts).
export interface PrFindingAnswersTable {
  finding_id: string;
  conversation_id: string;
  // The person's message n the answer answers.
  answer_to: number;
  created_at: Stamp;
}

// What's asked about lines selected in a PR's Archivos (#898), answered by
// its companion (domains/review/companion).
export interface PrQuestionsTable {
  id: Generated<string>;
  repo: string;
  pr: number;
  head_sha: string;
  path: string;
  line_from: number | null;
  line_to: number | null;
  quote: string;
  question: string;
  answer: string | null;
  status: string;
  error: string | null;
  asked_by: string;
  asked_at: Stamp;
  answered_at: MaybeStamp;
  // The question that opened the thread, on one asked after its answer.
  parent_id: string | null;
  // What ronin read as a change asked in it, offered to be made.
  proposed_change: string | null;
  // On the question that opens a thread: who resolved it, and when. Null: open.
  resolved_by: string | null;
  resolved_at: MaybeStamp;
}

// A PR's companion (#898): when someone last had it open, and when its
// process was launched and last said it's up.
export interface PrCompanionsTable {
  repo: string;
  pr: number;
  watched_at: MaybeStamp;
  launched_at: MaybeStamp;
  beat_at: MaybeStamp;
  // When the owner of its changes last did something with them (#898, part 6).
  changes_at: MaybeStamp;
}

// A change asked of a PR's companion (#898, part 6): a commit in its
// workshop, pushed when someone sends it (domains/review/companion).
export interface PrChangesTable {
  id: Generated<string>;
  repo: string;
  pr: number;
  head_sha: string;
  path: string | null;
  line_from: number | null;
  line_to: number | null;
  quote: Generated<string>;
  request: string;
  status: string;
  reply: string | null;
  subject: string | null;
  commit_sha: string | null;
  files: ColumnType<string[] | null, string | null | undefined, string | null>;
  error: string | null;
  asked_by: string;
  asked_at: Stamp;
  done_at: MaybeStamp;
  // From the chat over a preview (0067): the page, and the element pointed at.
  page: string | null;
  pick: ColumnType<ChangePickColumn | null, string | null | undefined, string | null>;
  // Made from what ronin offered in a question's thread.
  question_id: string | null;
  // Made in a chat (0085): the message that asked for it. Null for the companion's.
  conversation_id: string | null;
  message_n: number | null;
}

type ChangePickColumn = { label: string; selector?: string; component?: string; file?: string };

// What's asked of a PR's pending changes: send, discard, undo the last, keep.
export interface PrChangeActionsTable {
  id: Generated<string>;
  repo: string;
  pr: number;
  action: string;
  message: string | null;
  squash: Generated<boolean>;
  into_sha: string | null;
  status: string;
  result: string | null;
  error: string | null;
  asked_by: string;
  asked_at: Stamp;
  done_at: MaybeStamp;
}

// A PR's preview, up or paused (domains/previews/preview/state.ts, #898):
// `state` is its PreviewState.
export interface PrPreviewsTable {
  repo: string;
  pr: number;
  status: string;
  dir: string;
  state: ColumnType<unknown, string, string>;
  changed_at: Stamp;
}

// The variables a person gave a PR's preview (#1162), each value sealed
// (domains/runtime/preview-vars.ts). scripts/backup.sh leaves its rows out.
export interface PreviewVarsTable {
  repo: string;
  pr: number;
  name: string;
  value_sealed: string;
  set_by: string;
  set_at: Stamp;
}

// The dashboard's sessions (apps/api/http/sessions.ts), by their id's hash.
export interface DashboardSessionsTable {
  session_hash: string;
  login: string;
  created_at: ColumnType<Date, string | undefined, never>;
  expires_at: ColumnType<Date, string, string>;
}

// ronin's own model (#501, migrations/0022_own_model.ts). Nothing reads it
// yet: the import from the labels fills it.
type Id = Generated<string>;
type Created = ColumnType<Date, string | undefined, never>;

export type WorkState = 'new' | 'ready' | 'in_progress' | 'in_review' | 'done' | 'discarded';
export type WorkOrigin = 'assigned' | 'spec' | 'request' | 'exploration';
export type TaskState = 'pending' | 'in_progress' | 'in_review' | 'merged' | 'discarded';
export type ChangeState = 'open' | 'merged' | 'closed';
export type IntegrationRole = 'issues' | 'code' | 'agent' | 'notify' | 'access';
export type ActorProfile = 'app' | 'service_account' | 'personal';
export type ModelEntity = 'work' | 'task' | 'change' | 'request' | 'user' | 'comment';

export interface UsersTable {
  id: Id;
  name: string;
  created_at: Created;
  disabled_at: Date | null;
  // Their username in ronin, the login they enter with (#663): unique, not
  // their GitHub login. Null for whom the model only knows from GitHub.
  login: ColumnType<string | null, string | null | undefined, string | null>;
  // Their email and who they are in each repo's Linear team (#663).
  email: ColumnType<string | null, string | null | undefined, string | null>;
  linear: ColumnType<Record<string, { id: string; name: string }> | null, string | null | undefined, string | null>;
  // Who they are in each workspace's JIRA (0128, #1371), by its slug.
  jira: ColumnType<Record<string, { id: string; name: string }> | null, string | null | undefined, string | null>;
}

// A person's place in the team (#663, migrations/0037_team.ts), by the login
// they enter with today.
export interface TeamMembersTable {
  user_id: string;
  login: string;
  role: ColumnType<string, string | undefined, string>;
  repos: ColumnType<Record<string, unknown>, string | undefined, string>;
  workspaces: ColumnType<Record<string, unknown>, string | undefined, string>;
  notify: ColumnType<Record<string, string[]>, string | undefined, string>;
  added_by: string | null;
  added_at: ColumnType<Date | null, string | null | undefined, string | null>;
  last_seen_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface TeamSettingsTable {
  key: string;
  value: Json<unknown>;
}

// «Mis cuentas» (#617, migrations/0035_person_accounts.ts).
export interface PersonAccountsTable {
  id: Id;
  user_id: string;
  integration: string;
  site: ColumnType<string, string | undefined, string>;
  account_id: string;
  account_login: string | null;
  token_sealed: string;
  scopes: string | null;
  expires_at: ColumnType<Date | null, string | null | undefined, string | null>;
  created_at: ColumnType<Date, string | undefined, string>;
  checked_at: ColumnType<Date, string | undefined, string>;
}

export interface IdentityAccountsTable {
  id: Id;
  user_id: string;
  integration: string;
  site: ColumnType<string, string | undefined, string>;
  external_id: string;
  login: string | null;
  linked_at: Created;
}

export interface ConnectionsTable {
  id: Id;
  integration: string;
  name: string;
  roles: IntegrationRole[];
  actor_profile: ActorProfile | null;
  owner_user_id: string | null;
  credential_kind: string | null;
  credential_sealed: string | null;
  config: Json<Record<string, unknown>>;
  created_at: Created;
  disabled_at: Date | null;
}

// A slug a workspace had before (#662, migration 0049).
export interface WorkspaceSlugAliasesTable {
  slug: string;
  workspace_id: string;
}

// The model and effort of a workspace's runs (#713): its deep level's, and
// its fast and normal levels' (#739).
export interface AgentLevels {
  model?: string;
  effort?: string;
  tiers?: Partial<Record<'fast' | 'normal', { model?: string; effort?: string }>>;
}

export interface WorkspacesTable {
  id: Id;
  slug: string;
  name: string;
  issues_connection_id: string | null;
  issues_scope: Json<Record<string, unknown>>;
  code_connection_id: string | null;
  default_agent_connection_id: string | null;
  // The model and effort of its runs (#713), over the general ones: with
  // Claude, and under `codex`, with Codex, in its models (#1019).
  agent: ColumnType<AgentLevels & { codex?: AgentLevels }, string | undefined, string>;
  // The level its tasks run with (#1137), save the exceptions (task_levels).
  default_level: ColumnType<string, string | undefined, string>;
  // How much it uses the central node when it has runners (#1340).
  central_runs: ColumnType<CentralRuns, CentralRuns | undefined, CentralRuns>;
  created_at: Created;
}

export type CentralRuns = 'any' | 'busy' | 'never';

export interface WorkspaceMembersTable {
  workspace_id: string;
  user_id: string;
  role: 'admin' | 'member';
  joined_at: Created;
}

export interface WorkspaceAgentsTable {
  workspace_id: string;
  connection_id: string;
}

export interface AgentGrantsTable {
  workspace_id: string;
  connection_id: string;
  subject_type: 'all' | 'role' | 'user';
  subject: ColumnType<string, string | undefined, string>;
}

export interface ProjectsTable {
  id: Id;
  workspace_id: string;
  repo: string;
  config: Json<Record<string, unknown>>;
  created_at: Created;
  // Taken out of ronin from Ajustes (#662): kept, not worked on.
  archived_at: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface TrackerItemsTable {
  id: Id;
  workspace_id: string;
  connection_id: string;
  external_id: string;
  key: string | null;
  url: string | null;
  title: string;
  state: string | null;
  assignee: string | null;
  data: Json<Record<string, unknown>>;
  updated_externally_at: Date | null;
  synced_at: Stamp;
}

export interface RequestsTable {
  id: Id;
  workspace_id: string;
  project_id: string | null;
  channel: 'portal' | 'api';
  requester_id: string;
  requester_name: string | null;
  title: string;
  state: string;
  data: Json<Record<string, unknown>>;
  legacy_portal_number: number | null;
  created_at: Created;
  updated_at: Stamp;
}

export interface WorksTable {
  id: Id;
  workspace_id: string;
  project_id: string | null;
  // Its tracker's key (owner/repo#552, ENG-12), and its description (#501, B1).
  key: ColumnType<string | null, string | null | undefined, string | null>;
  body: ColumnType<string | null, string | null | undefined, string | null>;
  title: string;
  origin: WorkOrigin;
  request_id: string | null;
  state: WorkState;
  responsible_user_id: string | null;
  agent_connection_id: string | null;
  options: Json<Record<string, unknown>>;
  attempts: ColumnType<number, number | undefined, number>;
  runner_id: string | null;
  // The tracker's project it's in (0112, #1293), as `tracker_projects` has it.
  tracker_project_id: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Created;
  updated_at: Stamp;
  closed_at: Date | null;
}

export interface ChangesTable {
  id: Id;
  project_id: string;
  work_id: string | null;
  branch: string;
  state: ChangeState;
  head_sha: string | null;
  auto_merge: ColumnType<boolean, boolean | undefined, boolean>;
  draft: ColumnType<boolean, boolean | undefined, boolean>;
  attempts: ColumnType<number, number | undefined, number>;
  // Who linked it by hand to its work (#945); null for ronin's own.
  linked_by: ColumnType<string | null, string | null | undefined, string | null>;
  // As its integration last gave them (0112, #1293); null until it's read.
  title: ColumnType<string | null, string | null | undefined, string | null>;
  author: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Created;
  updated_at: Stamp;
}

export interface TasksTable {
  id: Id;
  work_id: string;
  position: number;
  title: string;
  // Its detail and the positions of the slices it needs (0083, #1002).
  body: ColumnType<string | null, string | null | undefined, string | null>;
  depends_on: ColumnType<number[], string | undefined, string>;
  // The spec's requirements it covers (0125, #1355): never written in its issue.
  covers: ColumnType<string[], string | undefined, string>;
  state: TaskState;
  change_id: string | null;
  // The tracker's project its issue is in (0112, #1293).
  tracker_project_id: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Created;
  updated_at: Stamp;
}

// What a task's run left for ronin to publish (#1220): its commit, kept in
// ronin's repo, and the pull request it opens on it (title and body, once
// pr.create was asked). `lease`: what the branch had on the repository when
// the run started, null when it wasn't there.
export interface StagedChangesTable {
  task_id: string;
  branch: string;
  base: string;
  sha: string;
  lease: string | null;
  title: string | null;
  body: string | null;
  closes: ColumnType<boolean, boolean | undefined, boolean>;
  // Its internal review (#1220): the commit it ended on, and what came of it.
  reviewed_sha: string | null;
  review_failed: ColumnType<boolean, boolean | undefined, boolean>;
  review_note: string | null;
  // What the review left open for a person (#1244), on the commit it ended on.
  review_findings: ColumnType<unknown, string | null | undefined, string | null>;
  // Its presentation, on the reviewed commit: { data } or { error }.
  presentation: ColumnType<unknown, string | null | undefined, string | null>;
  // On a pull request already published (#1256): its number, and the ids of
  // the findings the review of the new commits said they fixed.
  pr_number: number | null;
  review_resolved: ColumnType<unknown, string | null | undefined, string | null>;
  // What the run answered on the pull request, sent once the commit is on it.
  held: ColumnType<unknown, string | null | undefined, string | null>;
  staged_at: Created;
  updated_at: Stamp;
}

export interface ExternalRefsTable {
  id: Id;
  entity_type: ModelEntity;
  entity_id: string;
  connection_id: string;
  kind: string;
  external_id: string;
  url: string | null;
  // Its key as people read it, where it isn't its id (0084, #1002): a slice's issue in Linear or JIRA.
  key: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Created;
}

export interface BlocksTable {
  id: Id;
  entity_type: 'work' | 'change';
  entity_id: string;
  reason: string;
  // Why ronin blocked, of a `labeled` one ronin opened (0057, #839): what
  // Métricas groups by.
  cause: ColumnType<string | null, string | null | undefined, string | null>;
  detail: string | null;
  unblock: Json<Record<string, unknown>>;
  created_at: Created;
  resolved_at: Date | null;
  resolved_by_user_id: string | null;
}

export interface EventsTable {
  id: Id;
  at: Created;
  source: string;
  connection_id: string | null;
  entity_type: string | null;
  entity_id: string | null;
  kind: string;
  payload: Json<Record<string, unknown>>;
  on_behalf_of_user_id: string | null;
  acting_as: ActorProfile | null;
  dedupe_key: string | null;
}

export interface OutboxTable {
  id: Id;
  connection_id: string;
  operation: string;
  payload: Json<Record<string, unknown>>;
  idempotency_key: string;
  on_behalf_of_user_id: string | null;
  acting_as: ActorProfile;
  state: ColumnType<
    'pending' | 'sending' | 'done' | 'failed',
    'pending' | 'sending' | 'done' | 'failed' | undefined,
    'pending' | 'sending' | 'done' | 'failed'
  >;
  attempts: ColumnType<number, number | undefined, number>;
  next_attempt_at: Stamp;
  last_error: string | null;
  created_at: Created;
  done_at: Date | null;
  // The work or change it concerns (0023): where a write that can't go out
  // becomes a block.
  entity_type: 'work' | 'change' | null;
  entity_id: string | null;
}

// Métricas (#839, domains/metrics/sync.ts): a work, a change or a release
// of a workspace, as its integration told it.
export interface MetricsItemsTable {
  workspace_id: string;
  kind: 'work' | 'change' | 'release';
  key: string;
  connection_id: string;
  data: Json<Record<string, unknown>>;
  updated_at: Stamp;
}

// What groups issues in a tracker (#954, migration 0072): its children as
// the tracker gave them (contract/projects.ts's ProjectChild).
export interface TrackerProjectsTable {
  id: Id;
  workspace_id: string;
  connection_id: string;
  external_id: string;
  kind: string;
  key: string | null;
  title: string;
  body: ColumnType<string, string | undefined, string>;
  url: string;
  state_name: ColumnType<string, string | undefined, string>;
  open: ColumnType<boolean, boolean | undefined, boolean>;
  repo: string;
  children: Json<unknown[]>;
  read_at: Stamp;
  opened_at: ColumnType<Date | null, string | null | undefined, string | null>;
  created_at: Created;
  // The periodic queries saw it change (0116, #1293): read again when it's opened.
  stale: ColumnType<boolean, boolean | undefined, boolean>;
  // Whether it's finished, and whose it is (0124, #1352).
  partial: ColumnType<boolean, boolean | undefined, boolean>;
  made_by_ronin: ColumnType<boolean, boolean | undefined, boolean>;
  completed: ColumnType<boolean, boolean | undefined, boolean>;
  completed_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

// Issues delegated together (0129, #1146), and what each one waits for.
export interface WorkGroupsTable {
  id: Generated<number>;
  tracker_project_id: string;
  repo: string;
  asked_by: string;
  said: ColumnType<string, string | undefined, string>;
  state: 'reading' | 'ready' | 'failed';
  preview: ColumnType<boolean, boolean | undefined, boolean>;
  error: ColumnType<string | null, string | null | undefined, string | null>;
  worker: ColumnType<unknown, string | null | undefined, string | null>;
  created_at: Created;
  updated_at: Stamp;
}

export interface WorkGroupItemsTable {
  group_id: number;
  connection_id: string;
  external_id: string;
  key: string;
}

export interface WorkWaitsTable {
  group_id: number;
  external_id: string;
  needs_external_id: string;
  needs_key: string;
  why: string;
  source: 'tracker' | 'read' | 'person';
  against: ColumnType<string | null, string | null | undefined, string | null>;
  skipped_at: ColumnType<Date | null, string | null | undefined, string | null>;
  skipped_by: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface WorkProjectChecksTable {
  work_id: string;
  checked_at: Stamp;
}

export interface SyncCursorsTable {
  connection_id: string;
  scope: ColumnType<string, string | undefined, string>;
  cursor: string;
  updated_at: Stamp;
}

// What the dashboard lists of a repository (0113, #1293).
// What the periodic queries keep (0115, #1293).
export interface ViewingTable {
  key: string;
  seen_at: Stamp;
}

export interface CheckTimesTable {
  repo: string;
  seconds: number;
}

export interface IntegrationCallsTable {
  hour: Stamp;
  integration: string;
  calls: number;
  unchanged: number;
}

export interface ItemDocsTable {
  key: string;
  doc: Json<Record<string, unknown>>;
  used_at: Stamp;
}

export interface RepoReadsTable {
  repo: string;
  read_at: Stamp;
}

export interface RepoChangesTable {
  repo: string;
  number: number;
  position: number;
  state: string;
  title: string;
  shown: ColumnType<Record<string, unknown> | null, string | null, string | null>;
  closes: ColumnType<number[], string | undefined, string>;
}

export interface RepoIssuesTable {
  repo: string;
  number: number;
  position: number;
  state: string;
  title: string;
  url: ColumnType<string, string | undefined, string>;
  closed_by: number | null;
}

// What ronin decides about a pull request outside the code contract (#970,
// domains/model/pr-flags.ts): its auto-merge, and a spec's state.
export type SpecPrState = 'ready' | 'in-progress' | 'blocked' | 'done';

export interface PrFlagsTable {
  repo: string;
  pr: number;
  auto_merge: ColumnType<boolean, boolean | undefined, boolean>;
  auto_merge_by: ColumnType<string | null, string | null | undefined, string | null>;
  spec_state: ColumnType<SpecPrState | null, SpecPrState | null | undefined, SpecPrState | null>;
  updated_at: Stamp;
}

// The head of a PR a person last saw in Archivos (#955, apps/api/dashboard/items/visits.ts).
export interface PrVisitsTable {
  login: string;
  repo: string;
  pr: number;
  head_sha: string;
  visited_at: Stamp;
}

// A branch of ronin with another name on the repository (#991, platform/git/branch-names.ts).
// A machine that runs a workspace's work (#1340). `code_hash` until it joins,
// `secret_hash` from then on; `machine`, what its last beat said of it.
export interface RunnersTable {
  id: GeneratedAlways<string>;
  workspace_id: string;
  name: string;
  slots: number;
  code_hash: string | null;
  code_expires_at: MaybeStamp;
  secret_hash: string | null;
  joined_at: MaybeStamp;
  last_seen_at: MaybeStamp;
  machine: ColumnType<MachineState | null, string | null | undefined, string | null>;
  paused_at: MaybeStamp;
  machine_paused_at: MaybeStamp;
  created_by: string;
  created_at: Created;
}

export interface RunnerRunsTable {
  id: GeneratedAlways<string>;
  runner_id: string;
  run_id: string;
  launch: ColumnType<RemoteLaunch, string, never>;
  created_at: Created;
  claimed_at: MaybeStamp;
  seen_at: MaybeStamp;
  waited_at: Stamp;
  cancelled_at: MaybeStamp;
  ended: ColumnType<RunEnd | null, string | null | undefined, string | null>;
}

// What a run going on has changed so far (#1345): its last look at its checkout.
export interface RunChangesTable {
  run_id: string;
  version: string;
  commits: number;
  files: Json<RunFile[]>;
  read_at: Stamp;
}

export interface RunnerRunEventsTable {
  id: GeneratedAlways<string>;
  runner_run_id: string;
  event: ColumnType<RemoteEvent, string, never>;
}

export interface RunnerRunCallsTable {
  id: GeneratedAlways<string>;
  runner_run_id: string;
  call_id: string;
  call: ColumnType<RemoteCall, string, never>;
  answer: ColumnType<CallAnswer | null, string | null | undefined, string | null>;
  created_at: Created;
}

export interface BranchNamesTable {
  repo: string;
  ronin_branch: string;
  branch: string;
  created_at: Stamp;
}

// The issue an exploration opened for a finding (#970, domains/explorations/finding-issues.ts).
export interface FindingIssuesTable {
  repo: string;
  // `<app>/<id>`.
  finding: string;
  // Its number on GitHub, or the work's key in another tracker.
  issue: string;
  // The normalized huella of the finding that opened it (0077): a finding
  // with the same id and another huella isn't its. Null in the rows made
  // before, which count for any.
  fingerprint: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Stamp;
}

export interface Database {
  settings: SettingsTable;
  task_settings: TaskSettingsTable;
  claude_account_plans: ClaudeAccountPlansTable;
  claude_account_tokens: ClaudeAccountTokensTable;
  settings_log: SettingsLogTable;
  deploys: DeploysTable;
  meetings: MeetingsTable;
  portal_users: PortalUsersTable;
  portal_updates: PortalUpdatesTable;
  portal_requests: PortalRequestsTable;
  jobs: JobsTable;
  locks: LocksTable;
  lock_waits: LockWaitsTable;
  repo_state: RepoStateTable;
  runs: RunsTable;
  claude_usage: ClaudeUsageTable;
  claude_usage_history: ClaudeUsageHistoryTable;
  quotas: QuotasTable;
  agent_models: AgentModelsTable;
  agent_levels: AgentLevelsTable;
  task_levels: TaskLevelsTable;
  claude_account_profiles: ClaudeAccountProfilesTable;
  commands: CommandsTable;
  finding_decisions: FindingDecisionsTable;
  work_outcomes: WorkOutcomesTable;
  review_asks: ReviewAsksTable;
  change_autonomy: ChangeAutonomyTable;
  change_releases: ChangeReleasesTable;
  autonomy_levels: AutonomyLevelsTable;
  skill_instructions: SkillInstructionsTable;
  improvement_proposals: ImprovementProposalsTable;
  live_sessions: LiveSessionsTable;
  live_requests: LiveRequestsTable;
  live_tokens: LiveTokensTable;
  conversations: ConversationsTable;
  conversation_items: ConversationItemsTable;
  conversation_messages: ConversationMessagesTable;
  conversation_sessions: ConversationSessionsTable;
  chat_actions: ChatActionsTable;
  chat_gaps: ChatGapsTable;
  spec_sessions: SpecSessionsTable;
  follows: FollowsTable;
  seen_versions: SeenVersionsTable;
  spec_messages: SpecMessagesTable;
  staged_changes: StagedChangesTable;
  spec_prototypes: SpecPrototypesTable;
  spec_prototype_asks: SpecPrototypeAsksTable;
  pr_presentations: PrPresentationsTable;
  pr_findings: PrFindingsTable;
  pr_finding_answers: PrFindingAnswersTable;
  pr_questions: PrQuestionsTable;
  pr_companions: PrCompanionsTable;
  pr_changes: PrChangesTable;
  pr_change_actions: PrChangeActionsTable;
  pr_previews: PrPreviewsTable;
  preview_vars: PreviewVarsTable;
  dashboard_sessions: DashboardSessionsTable;
  person_accounts: PersonAccountsTable;
  users: UsersTable;
  identity_accounts: IdentityAccountsTable;
  connections: ConnectionsTable;
  workspaces: WorkspacesTable;
  workspace_slug_aliases: WorkspaceSlugAliasesTable;
  team_members: TeamMembersTable;
  team_settings: TeamSettingsTable;
  workspace_members: WorkspaceMembersTable;
  workspace_agents: WorkspaceAgentsTable;
  agent_grants: AgentGrantsTable;
  projects: ProjectsTable;
  tracker_items: TrackerItemsTable;
  requests: RequestsTable;
  works: WorksTable;
  changes: ChangesTable;
  tasks: TasksTable;
  external_refs: ExternalRefsTable;
  blocks: BlocksTable;
  events: EventsTable;
  outbox: OutboxTable;
  sync_cursors: SyncCursorsTable;
  metrics_items: MetricsItemsTable;
  tracker_projects: TrackerProjectsTable;
  work_project_checks: WorkProjectChecksTable;
  work_groups: WorkGroupsTable;
  work_group_items: WorkGroupItemsTable;
  work_waits: WorkWaitsTable;
  pr_flags: PrFlagsTable;
  // A repository's pull requests and issues as the dashboard lists them (0113, #1293).
  repo_reads: RepoReadsTable;
  // The page of an issue or a pull request (0114).
  item_docs: ItemDocsTable;
  viewing: ViewingTable;
  check_times: CheckTimesTable;
  integration_calls: IntegrationCallsTable;
  repo_changes: RepoChangesTable;
  repo_issues: RepoIssuesTable;
  pr_visits: PrVisitsTable;
  branch_names: BranchNamesTable;
  finding_issues: FindingIssuesTable;
  // The machines that run a workspace's work (0119, #1340).
  runners: RunnersTable;
  runner_runs: RunnerRunsTable;
  runner_run_events: RunnerRunEventsTable;
  runner_run_calls: RunnerRunCallsTable;
  run_changes: RunChangesTable;
}
