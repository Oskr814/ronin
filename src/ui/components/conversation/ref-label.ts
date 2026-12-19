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

// A change asked live to a prototype of the issue's spec (#931), from its page.
export interface PrototypeRefShown {
  kind: 'prototype';
  n: number;
  element?: { label: string };
}

// A finding on the PR's code (#1149, part 3), added from its card in Archivos.
export interface FindingRefShown {
  kind: 'finding';
  id: string;
  path: string;
  from: number;
  // Its kind: bug, risk…
  finding: string;
  title: string;
}

export type RefShown = PreviewRefShown | CodeRefShown | CommentRefShown | PrototypeRefShown | FindingRefShown;

// What each kind of finding is called (#1149), from the gravest.
export const FINDING_NAMES: Record<string, string> = {
  bug: 'posible error',
  risk: 'riesgo',
  behavior: 'cambio de comportamiento',
  decision: 'decisión',
  assumption: 'supuesto',
  shortcut: 'atajo',
  covered: 'abordado',
};

const base = (path: string) => path.split('/').at(-1) ?? path;
const lines = (from: number, to: number) => (from === to ? `${from}` : `${from}–${to}`);
const WHERE: Record<CommentRefShown['source'], string> = { thread: '', comment: 'comentario general', review: 'review' };

// «ana-qa · cart.ts:12», «ana-qa · comentario general», «cart.ts:10–12»,
// «coupon.ts:3 · posible error», «‹button› «Guardar»», «Preview · /pedidos», or «Prototipo 1 · ‹b› «Total»».
export function refLabel(r: RefShown): string {
  if (r.kind === 'code') return `${base(r.path)}:${lines(r.from, r.to)}`;
  if (r.kind === 'finding') return `${base(r.path)}:${r.from} · ${FINDING_NAMES[r.finding] ?? r.finding}`;
  if (r.kind === 'preview') return r.element ? r.element.label : `Preview · ${r.page}`;
  if (r.kind === 'prototype') return [`Prototipo ${r.n}`, r.element?.label].filter(Boolean).join(' · ');

  const where = r.path ? `${base(r.path)}${r.line ? `:${r.line}` : ''}` : WHERE[r.source] || 'comentario';

  return `${r.author || 'alguien'} · ${where}`;
}

// On hover: the comment's text, where the lines are, or the preview's page and where the element comes from.
export function refTitle(r: RefShown): string {
  if (r.kind === 'comment') return r.said.at(-1)?.body ?? '';
  if (r.kind === 'code') return `${r.path}:${lines(r.from, r.to)}`;
  if (r.kind === 'finding') return `${r.title}\n${r.path}:${r.from}`;
  if (r.kind === 'prototype') return 'Pedido en «Ajustar en vivo»';

  const from = [r.element?.component, r.element?.file].filter(Boolean).join(' · ');

  return [`En la preview, ${r.page}`, from].filter(Boolean).join('\n');
}
