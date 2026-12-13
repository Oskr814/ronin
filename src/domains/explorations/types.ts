import type { ViewportName, Charter, Signal, Severity, FindingState } from './memory.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

// The exploration PR as the tick works it (#970): its number, its branch,
// and whether it's ready and approved.
export interface ExplorationChange {
  number: number;
  branch: string;
  draft: boolean;
  approved: boolean;
  body: string;
}

// A comment on a file of the PR. `id` is the number the processed comments
// and the replies key on; a reply in a thread points at its first comment.
export interface FileComment {
  id: number;
  path: string;
  body: string;
  authorLogin: string;
  reactionsEyes: number;
  createdAt?: string;
  inReplyToId?: number;
  url?: string;
}

// A comment on a finding's file, or what was asked on it from the tablero
// (#446), which is answered there.
export type FichaComment = FileComment & { kind?: 'command' };

// A comment in the PR's conversation, or a general one asked from the tablero.
export interface PrComment {
  id: number;
  kind: 'issue' | 'review' | 'review-body' | 'command';
  body: string;
  authorLogin: string;
  reactionsEyes: number;
  createdAt?: string;
}

export interface FeedbackChange {
  findingId: string;
  titulo: string;
  kind: 'rechazada' | 'editada';
  detail: string;
  redo?: boolean;
}

export interface RedoItem {
  app: string;
  findingId: string;
  instruction: string;
  commentId: number;
  // A general PR comment is answered as a new comment, not in a thread;
  // one asked from the tablero (#446), there.
  kind?: 'issue' | 'review' | 'command';
}

export type Priority = 'normal' | 'alta' | 'excluida';

export interface InventoryFunction {
  id: string;
  nombre: string;
  rutas: string[];
  roles: string[];
  archivos: string[];
  // Written by the team; a refresh never overwrites these two.
  notas?: string;
  prioridad: Priority;
  // charter → last date it was explored with, per viewport.
  cobertura: Record<ViewportName, Partial<Record<Charter, string>>>;
  hallazgos: string[];
  // Date the function stopped showing up in the app; kept so its history
  // and findings aren't lost.
  retirada?: string;
}

export interface Inventory {
  // Last time the function list was refreshed from the app's code, and at
  // which commit — a refresh is skipped while the app's path hasn't changed.
  actualizado?: { fecha: string; sha: string };
  funciones: InventoryFunction[];
}

// An issue as a finding names it: a GitHub issue's number, or a work's key
// in another tracker (ENG-12).
export type IssueId = number | string;

export interface FindingMeta {
  id: string;
  tipo: 'hallazgo' | 'idea';
  titulo: string;
  funcion: string;
  senal: Signal | 'idea';
  gravedad: Severity;
  charter: Charter;
  viewport: ViewportName;
  rol: string;
  semilla: number;
  fecha: string;
  estado: FindingState;
  huella: string;
  // Its issue: the number of a GitHub issue of the repo, or the key of a
  // work of another tracker (ENG-12, #501 B7e).
  issue?: IssueId;
  // The issue whose request the run that found it was focused on (#376).
  origen?: IssueId;
  // A problem of the dev environment ronin ran (seed data, stubs), not of
  // the app: recorded and reviewed, but never an issue before the review.
  entorno?: boolean;
  motivo?: string;
  // Who decided its state in the review (the GitHub login of whoever
  // rejected, edited or approved it), and when.
  revisor?: string;
  revisado?: string;
}

export interface Finding extends FindingMeta {
  body: string;
}

export interface ExplorationMemory {
  dir: string;
  inventory: Inventory;
  findings: FindingMeta[];
  knowledge: string;
}

export interface DiscoveredFunction {
  id: string;
  nombre: string;
  rutas: string[];
  roles: string[];
  archivos: string[];
}

export interface Evidence {
  tipo: 'screenshot' | 'consola' | 'red' | 'medicion';
  // screenshot: a path inside the run's output dir. Others: what was seen.
  detalle: string;
  nota?: string;
}

export interface Candidate {
  tipo: 'hallazgo' | 'idea';
  titulo: string;
  senal: Signal | 'idea';
  gravedad: Severity;
  viewport: ViewportName;
  huella: string;
  pasos: string[];
  observado: string;
  esperado: string;
  evidencia: Evidence[];
  propuesta: string;
  // The "after" of the proposal, inside the run's output dir: a screenshot
  // of the app with a draft change, or a self-contained HTML drawing it.
  despues?: { imagen: string; nota?: string };
  // The draft change used for the "after" screenshot, if one was made.
  parche?: string;
}

export interface TriedTask {
  viewport: ViewportName;
  tarea: string;
  completada: boolean;
  pasos: number;
  notas?: string;
}

export interface FindingImage {
  url: string;
  nota?: string;
}

// A finding body read back into its parts, for the dashboard (#93): the
// inverse of renderFindingBody, also after replaceProposal,
// replaceAfterImage and replaceDraftPatch touched it. A part a body doesn't
// have (an idea without steps, a finding without an after) comes back empty.
export interface FindingBodyParts {
  functionName: string;
  pasos: string[];
  observado: string;
  esperado: string;
  evidencia: Array<{ tipo: string; detalle: string }>;
  antes: FindingImage[];
  propuesta: string;
  despues?: FindingImage;
  parche?: string;
}

export interface PlannedFunction {
  functionId: string;
  charter: Charter;
  role: string;
  reason: 'nueva' | 'cambiada' | 'prioritaria' | 'antigua' | 'azar' | 'foco' | 'elegida';
  // With a focus (#376): what to look at in this function, in words, drawn
  // from the request by the explore-focus agent.
  encargo?: string;
}

// Where a run looks, when someone says (#376): functions picked from the
// inventory by hand, a request in words (an issue's, or the dashboard's
// text), or both — the words then choose among the functions picked.
// Without one, the run plans as at night (planRun).
export interface ExploreFocus {
  functions?: string[];
  text?: string;
  // The issue the request came from: every finding links to it. A GitHub
  // issue's number, or a work's key in another tracker (ENG-12, #501 B7e).
  issue?: number | string;
}

export interface ExplorationPlan {
  seed: number;
  functions: PlannedFunction[];
}

export interface FindingFeedback {
  commentId: number;
  findingId: string;
  titulo: string;
  body: string;
  // What was said about the same finding before this comment, oldest first:
  // a comment like "rehacé el después con la corrección" only makes sense
  // next to the thread where that correction was discussed.
  conversacion?: Array<{ autor: 'ronin' | 'persona'; texto: string; mismoHilo: boolean }>;
}

export interface GeneralFeedback {
  commentId: number;
  body: string;
  // The general comments before it on the PR, oldest first.
  conversacion?: FindingFeedback['conversacion'];
}

export interface FindingSummary {
  app: string;
  id: string;
  titulo: string;
  estado: string;
  viewport: string;
}

export interface ExistingFindingSummary {
  id: string;
  funcion: string;
  titulo: string;
  estado: string;
  huella: string;
  motivo?: string;
}

export interface PublishedRun {
  summary: RunSummary;
  prNumber: number;
  batch: string;
}

export interface FindingCardComment {
  id: number;
  replyTo?: number;
  author: string;
  body: string;
  createdAt?: string;
  url?: string;
}

export interface FindingCard extends FindingBodyParts {
  app: string;
  id: string;
  tipo: FindingMeta['tipo'];
  titulo: string;
  funcion: string;
  senal: FindingMeta['senal'];
  gravedad: FindingMeta['gravedad'];
  charter: FindingMeta['charter'];
  viewport: FindingMeta['viewport'];
  rol: string;
  estado: FindingMeta['estado'];
  motivo?: string;
  // Who decided it in the review (GitHub login), and when.
  revisor?: string;
  revisado?: string;
  // A GitHub issue's number, or a work's key in another tracker (ENG-12).
  issue?: number | string;
  entorno?: boolean;
  // The file in the PR's branch: its path, where a comment on it goes, and on GitHub.
  path: string;
  url: string;
  // The after it had before ronin redid it, when it did.
  previousAfterImage?: FindingImage;
  comments: FindingCardComment[];
}

export interface ExplorationReview {
  fetchedAt: string;
  branch: string;
  base: string;
  fichas: FindingCard[];
  runs: Array<{ app: string; id: string; url: string }>;
  error?: string;
}

export interface ExplorationPr {
  number: number;
  headRefName: string;
  baseRefName: string;
}

// An /explore on a work of another tracker (#501, B7e): its key.
export type ExplorationTrigger = { kind: 'noche' } | { kind: 'issue'; issueNumber: number } | { kind: 'work'; key: string } | { kind: 'manual'; by?: string };

export interface ExplorationRunFunction {
  id: string;
  charter: string;
  role: string;
  reason: string;
  status: 'explorada' | 'fallo' | 'omitida';
  viewports: string[];
  error?: string;
}

export interface ExplorationRunRecord {
  id: string;
  repo: string;
  app: string;
  trigger: ExplorationTrigger;
  startedAt: string;
  endedAt?: string;
  state: 'running' | 'ok' | 'error';
  error?: string;
  maxFunctions?: number;
  until?: string;
  // Once it ran: the run's id in the repo (runs/<runId>.md), its seed and the PR it went to.
  runId?: string;
  seed?: number;
  prNumber?: number;
  functions?: ExplorationRunFunction[];
  findings?: Array<{ id: string; titulo: string; tipo: string; gravedad: string }>;
  discarded?: number;
  // Left for the next run: the evaluator had no Claude quota (#382).
  deferred?: number;
  inventory?: { added: string[]; retired: string[] };
  // Where it looked, when someone said (#376): the request, cut short, and
  // the functions picked by hand. `unfocused`: why it explored nothing.
  focus?: { text?: string; functions?: string[]; issue?: number | string };
  unfocused?: string;
}

export interface FunctionOutcome {
  planned: PlannedFunction;
  status: 'explorada' | 'fallo' | 'omitida';
  tareas: TriedTask[];
  error?: string;
}

export interface RunSummary {
  runId: string;
  seed: number;
  plan: ExplorationPlan;
  outcomes: FunctionOutcome[];
  findings: Finding[];
  discarded: Array<{ titulo: string; funcion: string; motivo: string }>;
  runFile: string;
  inventory: { added: string[]; retired: string[]; refreshed: boolean };
  // Candidates the evaluator couldn't see for lack of Claude quota (#382):
  // kept for the app's next run, which evaluates them with its own.
  deferred: Array<{ titulo: string; funcion: string }>;
  focus?: ExploreFocus;
  // A focused run whose request no function fits: why, in the agent's words.
  unfocused?: string;
}

export interface NightWindow {
  startMinutes: number;
  endMinutes: number;
}

export interface ExploreWorkerRequest {
  repo: string;
  appName: string;
  maxFunctions?: number;
  // Where to look, from Explorar ahora (#376). An /explore's is its issue's
  // request, read by the worker when it starts (issueFocus).
  focus?: ExploreFocus;
  // The /explore comment that asked for it, to answer and react to.
  // `commands`: the ones asked from the tablero (#446), answered there. On
  // a work of another tracker (#501, B7e), only from the tablero: no
  // number, and the work its focus comes from.
  trigger?: { issueNumber: number | null; work?: { key: string; ref: ExternalRef; text?: string }; commentIds: number[]; commands?: number[] };
  // Nightly runs stop starting new functions once the window closes; one
  // from the dashboard, once its time cap is up.
  until?: string;
  // Who started it from the dashboard (#155), for the run's record.
  by?: string;
  // Instead of a run: redo the after images reviewers asked for.
  redo?: { prNumber: number; batch: string; items: RedoItem[] };
}
