// A comment that asks ronin for something (#970): read from the code
// integration or written from the tablero (a command). Its own type, outside
// platform/github/, for the flows that answer mentions and the review.

// Where a comment lives: the PR's or issue's conversation, a thread on the
// diff, the text a review was submitted with (#351), or a request from the
// tablero (#446). Each has its own id space.
export type CommentKind = 'issue' | 'review' | 'review-body' | 'command';

export interface Comment {
  id: number;
  kind: CommentKind;
  body: string;
  reactionsEyes: number;
  authorLogin: string;
  createdAt?: string;
  // Inline review comments only: the thread the comment lives in, so a
  // mention like "@ronin arreglá esto" in a reply can be understood without
  // the agent rediscovering what "esto" points at.
  thread?: CommentThread;
}

export interface CommentThread {
  path: string;
  // null when the thread is outdated (its line no longer exists in the diff).
  line: number | null;
  diffHunk: string;
  // Every published comment in the thread, oldest first, including the one
  // this thread is attached to.
  comments: Array<{ id: number; authorLogin: string; body: string }>;
}
