import type { Db } from '@platform/db/db.js';
import { currentPart, isClosed, partName, partOf, partSays, threadOf, type SpecPart, type SpecThread } from './parts.js';
import { saidIn, saidSince, type Said } from './said.js';
import { conversationsOf, type PartConversation } from './store-parts.js';
import type { Conversation } from './types.js';

// What a part's agent knows of the spec's one chat (#1209): the page of who
// writes, with what it may do there, and what was said in the other parts.
// Each part's session is its own, so the next one starts clean, with the
// summary of the ones before it.

const named = (part: SpecPart) => (part.position === null ? 'el spec' : `la parte ${part.position}`);

// The page's own rules, said each turn: the spec goes on while the session is up.
export function placeText(thread: SpecThread, here: SpecPart): string {
  const current = currentPart(thread);
  const where = `Esta conversación es la de un spec, «${thread.title}», y sus ${thread.total} partes: una sola para todas.`;
  const page =
    here.position === null ? 'la página del spec, ya aprobado' : `la página de ${named(here)} de ${thread.total}, «${here.title}» (${partSays(here)})`;
  const from = `${where} Quien te escribe está en ${page}: de eso habla, salvo que diga otra cosa.`;
  const unclear = 'Si no queda claro si pregunta o pide un cambio, responde y pregúntale si quiere el cambio, sin pedirlo.';

  if (isClosed(here)) {
    const toCurrent =
      current?.open === true
        ? `Si tiene que ver con ${named(current)}, «${current.title}», que está en curso, pide \`part.change\`; si es otra cosa, \`issues.create\`, con un solo issue.`
        : 'Pide `issues.create`, con un solo issue: ahora no hay una parte con una rama donde hacerlo.';

    return `${from} Su código ya está en la rama principal. Si pregunta algo, respóndelo y nada más: no pidas nada ni ofrezcas el cambio. Si pide un cambio, no lo haces aquí: ${toCurrent} El cambio en la parte se pide en el momento; el issue nuevo deja una tarjeta que la persona confirma. Di en una línea por qué no va en esta parte. ${unclear}`;
  }
  if (here.open) return `${from} Lo que pida de ella se hace en su rama.`;

  return `${from} Todavía no tiene código. Si pregunta algo, respóndelo con su plan. Si pide un cambio, respóndele que queda anotado para cuando se implemente: quien la implemente lee esta conversación. ${unclear}`;
}

interface Around {
  thread: SpecThread;
  here: SpecPart;
  others: PartConversation[];
}

async function around(db: Db, conversation: Pick<Conversation, 'id' | 'repo' | 'items'>): Promise<Around | null> {
  const thread = conversation.repo === null ? null : await threadOf(db, conversation.repo, conversation.items);
  const here = thread && partOf(thread, conversation.items);
  if (!thread || !here) return null;

  return { thread, here, others: (await conversationsOf(db, thread)).filter((c) => c.id !== conversation.id) };
}

export async function placeOfTurn(db: Db, conversation: Pick<Conversation, 'id' | 'repo' | 'items'>): Promise<string | null> {
  const found = await around(db, conversation);

  return found && placeText(found.thread, found.here);
}

// What was said in the other parts since `since`; all of it, with null: of
// the closed ones their summary, and only what was said if they have none.
export async function partsTalk(db: Db, conversation: Pick<Conversation, 'id' | 'repo' | 'items'>, since: string | null): Promise<string | null> {
  const found = await around(db, conversation);
  if (!found?.others.length) return null;

  const summed = (c: PartConversation) => since === null && c.closedN !== null && Boolean(c.summary);
  const summaries = found.others
    .filter(summed)
    .map((c) => `Resumen de lo que se habló en ${named(c.part)}, «${c.part.title}» (${partSays(c.part)}):\n${c.summary}`);
  const said = await Promise.all(
    found.others.map(async (c): Promise<Said[]> =>
      (await saidIn(db, c, summed(c) ? c.closedN! : 0)).map((s) => ({ ...s, who: `[${partName(c.part)}] ${s.who}` })),
    ),
  );
  const rest = saidSince(said.flat(), since);

  return [...summaries, ...(rest ? [rest] : [])].join('\n\n---\n\n') || null;
}

// What was asked in a part's chat before ronin implements it, for the run that does.
export async function askedOfPart(db: Db, repo: string, spec: string, position: number): Promise<string | null> {
  const thread = await threadOf(db, repo, [spec]);
  if (!thread) return null;

  const own = (await conversationsOf(db, thread)).filter((c) => c.part.position === position);

  return saidSince((await Promise.all(own.map((c) => saidIn(db, c)))).flat(), null);
}
