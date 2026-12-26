import type { Proposal, SimilarIssue } from '@domains/report/types.js';

// A report under way, in the chat's column.

export type Step =
  // «¿Qué pasa?», in the box.
  | 'write'
  | 'searching'
  // The list of issues like it, and whether it's one of them.
  | 'similar'
  // The agent reads the code.
  | 'reading'
  // Without an agent: «¿Cómo se reproduce?», in the box.
  | 'steps'
  // The issue, to correct and send.
  | 'review'
  // It was sent, or left ready in GitHub: the screenshot, by hand.
  | 'shot'
  | 'done'
  | 'cancelled';

export interface Draft extends Proposal {
  what: string;
  logs: string;
}

export interface Report {
  step: Step;
  // What's written in the box.
  text: string;
  draft: Draft;
  // What the person said, as it's shown: what happens, and the steps when they were asked.
  said: { what: string; steps: string };
  // Null: GitHub couldn't say.
  similar: SimilarIssue[] | null;
  // They said it's none of those.
  none: boolean;
  // The agent completed it.
  byAgent: boolean;
  // The changes asked for on the card, and whether each was done.
  changes: Array<{ ask: string; state: 'working' | 'done' | 'failed' }>;
  busy: boolean;
  error: string | null;
  // What the issue says of the installation; whether it goes with the person's account.
  place: { install: string; version: string; account: boolean } | null;
  // GitHub refused the account connected: it goes by the form.
  refused: boolean;
  sent: { number: number | null; url: string; left: Array<'logs' | 'cause'> } | null;
  // The image: its address, to open or download it, and itself as text, the
  // only way the page's security policy shows it. Null while it's drawn, or
  // when it couldn't be.
  shot: { blob: Blob; url: string; data: string } | null;
  // Since when it searches, reads or changes the card.
  since: string;
}

export const newReport = (): Report => ({
  step: 'write',
  text: '',
  draft: { title: '', what: '', steps: '', cause: '', logs: '' },
  said: { what: '', steps: '' },
  similar: [],
  none: false,
  byAgent: false,
  changes: [],
  busy: false,
  error: null,
  place: null,
  refused: false,
  sent: null,
  shot: null,
  since: new Date().toISOString(),
});

export const changing = (r: Report): boolean => r.changes.at(-1)?.state === 'working';

// The first sentence, for a title nobody wrote.
export const firstSentence = (text: string): string => (/^.*?[.!?\n]/.exec(text.trim())?.[0] ?? text.trim()).replace(/[.\n]$/, '').slice(0, 120);

// What the text says that shouldn't be in a public issue: a repository of
// the installation, an email, an address of an internal network.
export function privateIn(text: string, repos: string[]): string[] {
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = repos.filter((repo) => {
    if (repo.toLowerCase() === 'oskr814/ronin') return false;
    const name = repo.split('/')[1] ?? repo;

    return (
      text.toLowerCase().includes(repo.toLowerCase()) ||
      (name.length >= 4 && new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(?![\\p{L}\\p{N}])`, 'iu').test(text))
    );
  });
  const others = text.match(
    /[\w.+-]+@[\w-]+\.[\w.-]*\w|\b[\w-]+\.[\w-]+\.ts\.net\b|\b(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))(?:\.\d{1,3}){2,3}\b/g,
  );

  return [...new Set([...named, ...(others ?? [])])];
}
