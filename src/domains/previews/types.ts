import type { AppUser, StepTiming } from '@domains/runtime/types.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

// `update` moves a preview that's up to its PR's new head (updatePreview):
// nobody asked for it in a comment, so it answers on the PR.
export type PreviewWorkerRequest =
  | {
      repo: string;
      prNumber: number;
      action: 'up' | 'stop';
      // What followed the command: an app and/or what the data should look
      // like — see resolvePreviewArgs.
      args?: string;
      // The command asked from the tablero (#446), to answer there.
      command?: string;
      // Who asked for it (a login of ronin's): the preview is theirs (`by`).
      by?: string;
      // From scratch, even if it's up on the same commit (#1073).
      fresh?: boolean;
    }
  | { repo: string; prNumber: number; action: 'update' }
  // What someone asks of the data of a preview up (#1073), on its stack.
  | { repo: string; prNumber: number; action: 'data'; text: string; command?: string }
  // Its variables changed (#1162): the app starts again with them. Never
  // the values here: the request is an argument of the process.
  | { repo: string; prNumber: number; action: 'vars'; command?: string };

// Up, or paused (#898, part 4): its app stopped with its data kept, for
// /preview (or the tablero) to bring back at the PR's head. A preview taken
// down has no state.
export type PreviewStatus = 'up' | 'paused';

export interface PreviewState {
  prNumber: number;
  status: PreviewStatus;
  // The checkout it runs from: the PR's workshop.
  dir: string;
  // When it was paused (ISO), and why: its time ran out, or another took its place.
  pausedAt?: string;
  pausedBy?: 'ttl' | 'limit' | 'restart';
  appName: string;
  sha: string;
  url: string;
  published?: Array<{ public: number; local: number }>;
  // Before the preview range: published on the local port itself.
  ports?: number[];
  // When it came up, or was last brought back from a pause (ISO): what
  // previewTtlMinutes counts from.
  startedAt?: string;
  // Up, but prepare-preview-data is still making the data the PR's test
  // steps need: the dashboard says so instead of offering a URL that would
  // be tried without them. Cleared once the data is done (or failed).
  preparing?: boolean;
  // What followed /preview, so bringing it up again from scratch prepares
  // the same data again; and the part of it that describes the data, for
  // completing it when it follows the PR in place.
  args?: string;
  instruction?: string;
  // A commit of the PR it couldn't follow in place (updatePreview), and
  // why: it stays where it was, with its data, until someone brings it up
  // again from scratch or a later commit can be followed.
  held?: { sha: string; reason: string };
  // When it last moved to a new commit (ISO). startedAt doesn't change:
  // the TTL counts from the first boot.
  updatedAt?: string;
  // Asked from the tablero (#446): its updates are told there, not on the PR.
  origin?: 'tablero';
  // Who brought it up last (a login of ronin's): only they change it from
  // its chat (#1084). A preview brought up before this doesn't say.
  by?: string;
  // Who to log in as and what was prepared to try the PR with (#518): the
  // tablero shows them in the item's Preview tab. `data` is what the latest
  // preparation left: an update's added to the first's.
  users?: PreviewUser[];
  data?: PreviewData;
  // While a live session is open (#752): the port of its proxy, which the
  // preview's first public port points at instead of the app.
  liveProxy?: number;
  // Which version of its variables the app has (domains/runtime/preview-vars.ts), when a person gave it some.
  varsVersion?: string;
  // How long its last bring-up, resume or update took, phase by phase:
  // where its time goes.
  timings?: PreviewTimings;
  // What the check found when it came up and ronin couldn't fix
  // (preview/check.ts): it was handed over all the same.
  check?: PreviewCheck;
  // The services that went down while it was up (preview/watch.ts).
  crashed?: PreviewCrash[];
}

export interface PreviewCheck {
  problems: string[];
  // The commit it was checked on: the ones the preview follows after aren't.
  sha?: string;
  // What ronin changed of the manifest to fix it, and how each ended.
  tried?: string[];
  // Why its agent says it isn't the manifest's.
  diagnosis?: string;
}

export interface PreviewCrash {
  service: string;
  exitCode: number;
  oom: boolean;
  at: string;
  // It went down again after ronin started it once more: it stays down.
  again: boolean;
}

// The phases of bringing a preview up (`start`), back from a pause
// (`resume`) or to a new commit (`update`), in ms. `urlMs` and `dataMs`
// count from `at`, the rest are each its own phase's. A phase that didn't
// happen isn't there.
export interface PreviewTimings {
  kind: 'start' | 'resume' | 'update';
  at: string;
  // The manifest's steps (appUp, appRerun), and the wait for its baseUrl.
  steps: StepTiming[];
  // Whether it works, before handing it over (check.ts): the last check's.
  checkMs?: number;
  // Until the URL was handed over.
  urlMs?: number;
  // The agents and the PR's script that prepare its data (data.ts).
  seedCatalogMs?: number;
  dataScriptMs?: number;
  dataDeltaMs?: number;
  dataAgentMs?: number;
  // Until its data was ready (or couldn't be).
  dataMs?: number;
}

// The data phases of PreviewTimings, as prepareData and completeData measure them.
export type DataTimings = Pick<PreviewTimings, 'seedCatalogMs' | 'dataScriptMs' | 'dataDeltaMs' | 'dataAgentMs'>;

export type PreviewUser = Pick<AppUser, 'role' | 'username' | 'password'>;

// What prepare-preview-data left ready, or why it couldn't run — the preview
// is delivered either way. `base`: the seeded records to try the PR with,
// when the agent found the base seed enough and prepared nothing.
// `seedOnly`: no agent ran, because «Cómo probar» asks for nothing beyond
// the base seed (dataPlan).
export type PreviewData = { preparado: string[]; noPreparado: string[]; base?: string[]; seedOnly?: boolean } | { error: string };

// What adjusting the data of a preview up came to (preview/adjust.ts,
// #1073): `ajustado`, what changed; the rest, the data as it is now.
export type AdjustedData = { ajustado: string[]; preparado: string[]; noPreparado: string[] } | { error: string };

export interface PreviewResult {
  appName: string;
  sha: string;
  url: string;
  users: AppUser[];
  // Why this app, when the PR doesn't change it — see untouchedAppNote.
  note?: string;
  // What ronin's agent changed in the manifest for the app to come up
  // (preview/repair.ts), when it did: its one-line reason.
  learned?: string;
  // What doesn't work in it, when ronin couldn't fix it (PreviewState.check).
  check?: PreviewCheck;
  data?: PreviewData;
  // The data still to prepare, when the URL goes first (#898, part 5):
  // the caller awaits it after handing the URL over.
  pendingData?: () => Promise<PreviewData | undefined>;
}

// A port of the preview range published to one the app listens on.
export interface PreviewPublication {
  public: number;
  local: number;
}

export type PreviewUpdate =
  // Already on the PR's head: nothing to do.
  | { kind: 'current' }
  // Same app, same stack, ports and data; `rerun` names the manifest steps
  // that ran again (none when the dev servers took the change on their own).
  // `data`: what was added for the new commits; `dataKept`: why what was
  // there still covers them (see completeData).
  | { kind: 'in-place'; from: string; sha: string; url: string; rerun: string[]; data?: PreviewData; dataKept?: string }
  // Not followed, because of `reason`: it stays on `from`, with its data.
  // It's never brought up from scratch on its own (#919).
  | { kind: 'held'; from: string; sha: string; reason: string };
