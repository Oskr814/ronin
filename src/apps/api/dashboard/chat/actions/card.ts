import type { Db } from '@platform/db/db.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import type { Term } from '@platform/integrations/registry/vocabulary.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { refIssue } from '@apps/api/dashboard/items/detail.js';
import type { ActionView, ItemRef } from '@apps/api/dashboard/items/types.js';

// What a card says (#1081, 3.4): what will be done, in the words of the
// item's integration, the page's own button, and whole what goes out on the
// person's behalf, since ronin wrote it.

const VERBS: Record<string, string> = {
  approve: 'Aprobar',
  'approve-spec': 'Aprobar el spec de',
  'request-changes': 'Pedir cambios en',
  merge: 'Mergear',
  'close-pr': 'Cerrar',
  assign: 'Delegarle a ronin',
  'reply-comment': 'Responder en',
};

const TEXTS: Record<string, { field: string; label: string }> = {
  'request-changes': { field: 'body', label: 'Qué hay que cambiar' },
  'close-pr': { field: 'reason', label: 'Motivo' },
  assign: { field: 'text', label: 'Contexto' },
};

// «el pull request #27», «la incidencia ENG-12».
const named = (term: Term, n: number | undefined) => `${term.article} ${term.one}${n !== undefined ? ` ${term.prefix}${n}` : ''}`;

const sentence = (words: string) => words.replace(/\bde el\b/g, 'del').replace(/^./, (c) => c.toUpperCase());

export interface CardOf {
  repo: string;
  ref: ItemRef;
  pr: number | undefined;
  listed: ActionView;
  // What it publishes, when it isn't one field of what ronin passed (the answers to comments).
  text?: { label: string; value: string };
}

export async function cardOf(db: Db, row: Pick<ChatAction, 'action' | 'input'>, { repo, ref, pr, listed, text }: CardOf): Promise<ChatActionCard> {
  const words = (await repoVocabularies(db, [repo]))[repo];
  const issue = refIssue(ref);
  const onIssue = row.action === 'assign';
  const object = onIssue ? named(words.issue, issue ?? listed.target) : named(words.change, pr ?? listed.target);
  const asked = TEXTS[row.action];
  const value = asked ? row.input[asked.field] : undefined;
  const notes = [listed.help];
  // Closing a PR from the chat leaves its issue as it is (#1081, doubt 5).
  if (row.action === 'close-pr' && issue !== undefined)
    notes.push(sentence(`${named(words.issue, issue)} sigue ${words.issue.article === 'la' ? 'abierta' : 'abierto'}.`));

  return {
    title: sentence(`${VERBS[row.action] ?? listed.label} ${object}`),
    button: listed.label,
    ...(text ? { text } : asked && typeof value === 'string' && value ? { text: { label: asked.label, value } } : {}),
    notes: notes.filter(Boolean),
  };
}
