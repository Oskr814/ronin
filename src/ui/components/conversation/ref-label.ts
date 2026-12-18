// What a chat message points at (#1080, #1084), as its chip says it: a
// comment, lines of a file, or the preview's page and the element pointed
// at. The dashboard's chat and the preview's show it the same. The shapes
// are the least each needs: ui/ doesn't import the server's types.

export interface PreviewRefShown {
  kind: 'preview';
  page: string;
  element?: { label: string; component?: string; file?: string };
}

export interface CodeRefShown {
  kind: 'code';
  path: string;
  from: number;
  to: number;
}

export interface CommentRefShown {
  kind: 'comment';
  source: 'thread' | 'comment' | 'review';
  author: string;
  path?: string;
  line?: number;
  said: Array<{ body: string }>;
}

export type RefShown = PreviewRefShown | CodeRefShown | CommentRefShown;

const base = (path: string) => path.split('/').at(-1) ?? path;
const lines = (from: number, to: number) => (from === to ? `${from}` : `${from}–${to}`);
const WHERE: Record<CommentRefShown['source'], string> = { thread: '', comment: 'comentario general', review: 'review' };

// «ana-qa · cart.ts:12», «ana-qa · comentario general», «cart.ts:10–12»,
// «‹button› «Guardar»», or «Preview · /pedidos».
export function refLabel(r: RefShown): string {
  if (r.kind === 'code') return `${base(r.path)}:${lines(r.from, r.to)}`;
  if (r.kind === 'preview') return r.element ? r.element.label : `Preview · ${r.page}`;

  const where = r.path ? `${base(r.path)}${r.line ? `:${r.line}` : ''}` : WHERE[r.source] || 'comentario';

  return `${r.author || 'alguien'} · ${where}`;
}

// On hover: the comment's text, where the lines are, or the preview's page and where the element comes from.
export function refTitle(r: RefShown): string {
  if (r.kind === 'comment') return r.said.at(-1)?.body ?? '';
  if (r.kind === 'code') return `${r.path}:${lines(r.from, r.to)}`;

  const from = [r.element?.component, r.element?.file].filter(Boolean).join(' · ');

  return [`En la preview, ${r.page}`, from].filter(Boolean).join('\n');
}
