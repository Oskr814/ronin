// What people asked to change on a pull request of ronin's, once merged
// (#1341): the problems among it are what its review missed.

// 'code' and 'screen' are problems: one that reading the code would have
// shown, and one that only shows using the app. 'known', one the review had
// already pointed out; 'repeat', one asked before on the same PR; 'other', a
// preference, a new idea or a question.
export const ASK_KINDS = ['code', 'screen', 'known', 'repeat', 'other'] as const;
export type AskKind = (typeof ASK_KINDS)[number];

// One as the agent reads it.
export interface Ask {
  text: string;
  // Where it was said: a file's line, a page of the preview.
  where?: string;
  // The commit that attended it, when ronin noted it.
  done?: string;
}

export interface ReadAsk {
  kind: AskKind;
  title: string;
}
