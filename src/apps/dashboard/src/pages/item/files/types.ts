import type { ComponentType, ReactNode, RefObject } from 'react';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import type { PendingReview, PrFile, Side } from './diff.js';
import type { PrFiles } from './model.js';
import type { PrQuestion } from './companion.js';
import type { PrChange } from './changes.js';
import type { RoninEntry } from './ronin.js';
import type { Finding } from './findings/model.js';

// A comment being written: where, and what.
export interface Composing {
  path?: string;
  subject?: 'line' | 'file';
  side?: Side;
  // The hunk a range can't go past, and the line it started on.
  hunk?: number;
  anchor?: number;
  line?: number;
  startLine?: number;
  // A reply to a thread (to its last comment), or a pending comment edited.
  reply?: string;
  commentId?: string;
  edit?: string;
  text: string;
  preview: boolean;
  sending?: 'now' | 'review' | 'edit' | 'ronin' | false;
  error?: string | null;
}

// The files read whole for "show more lines", by item and path, at the head they were read at.
export interface Content {
  sha?: string;
  lines?: string[];
  loading?: boolean;
  error?: string | null;
}

// What a file's card needs from the tab.
export interface FilesCtx {
  item: SnapshotItem;
  // Changes with nothing to comment on: a live session's (#752), not yet a commit.
  readOnly?: boolean;
  // A spec's PR while its conversation goes on (#772): the conversation's
  // id, and its Markdown takes the draft's comments, sent to it.
  specSession?: string;
  // A PR the person can comment on from what they select (#796): the
  // draft's menu, and its comments sent together as their review.
  notesOn?: boolean;
  // What's been asked of the PR's companion about its lines, and the answers (#898).
  asked?: PrQuestion[];
  // The changes asked of it (part 6), each on its lines when asked on them (#960),
  // and all that was asked of ronin, whose lines the diff marks.
  changes?: PrChange[];
  roninAsked?: RoninEntry[];
  // The lines of the file that were asked about: a card's own.
  marked?: Set<number>;
  // The PR's findings by file (#1149): each underlined on its piece of code.
  findings?: Map<string, Finding[]>;
  data: PrFiles;
  ronin: string | undefined;
  // Whose comments get «bot»: ronin's login, unless it's a person's own account.
  bot: string | undefined;
  review: PendingReview | null;
  comp: Composing | null;
  box: RefObject<HTMLTextAreaElement | null>;
  busy: Set<string>;
  split: boolean;
  contents: Map<string, Content>;
  exp: Record<string, Record<string, number>>;
  setComp(c: Composing | null): void;
  openComposer(spot: Omit<Composing, 'text' | 'preview'> & { text?: string }): void;
  focus(): void;
  send(how?: 'now' | 'review' | 'edit'): Promise<void>;
  // Asking ronin for a change on the spot (#491); null when it can't be asked here.
  askRonin: (() => Promise<void>) | null;
  resolve(threadId: string, resolved: boolean): Promise<void>;
  // Whether a thread can be resolved here: the item's list offers it (#1081).
  // Reopening one doesn't ask the list.
  resolvable?: boolean;
  deletePending(nodeId: string): Promise<void>;
  showMore(path: string, at: string, more: number): Promise<void>;
  suggest(): void;
  // A draft's line numbers (#772): read only, they still open a menu for a
  // comment to ronin; and what's pending under each line.
  onLine?: (path: string, line: number, text: string, at: HTMLElement) => void;
  notes?: (path: string, line: number) => ReactNode;
}

export type ComposerT = ComponentType<{ ctx: FilesCtx; file: PrFile | null }>;

// What a card calls: the tab's, plus its own fold and "viewed".
export type CardCalls = Pick<FilesCtx, 'setComp' | 'openComposer' | 'focus' | 'send' | 'resolve' | 'deletePending' | 'showMore' | 'suggest'> & {
  askRonin: () => Promise<void>;
  // The file whole, at the pull request's head (#1146).
  openWhole(path: string): void;
  toggle(file: PrFile): void;
  setViewed(path: string, on: boolean): void;
};

// What's true now for the cards' calls (#504).
export interface Latest {
  ctx: FilesCtx;
  // The file whole, at the pull request's head (#1146).
  openWhole(path: string): void;
  toggle(file: PrFile): void;
  setViewed(path: string, on: boolean): void;
}
