import { z } from 'zod';

// Deciding what someone asked for, in the chat of its page (#1467): ronin
// proposes how to do it, the team decides, and the person is written to.
// Offered to the chat only (apps/api/dashboard/chat/requests.ts).

const MAX_TEXT = 2_000;

const words = z.string().trim().min(1).max(MAX_TEXT);

const said = 'Se publica en el issue del pedido: sin nada privado ni ajeno a él';

export const REQUEST_CHAT_ACTIONS = {
  'request.propose': {
    summary:
      'Propone cómo hacer el pedido de esta conversación, cuando ya está claro qué se haría: deja una tarjeta con la lista y sus botones, para que la persona elija. No hace nada hasta su clic. Con otro ajuste, pídela de nuevo: reemplaza la anterior.',
    input: z
      .object({
        how: z
          .enum(['direct', 'spec'])
          .describe(
            'Lo que recomiendas: "direct", hacerlo sin un spec, porque es acotado; "spec", conversarlo antes, porque quedan decisiones que cambian lo que se construye',
          ),
        text: words.describe(
          `Una lista corta en Markdown. Con "direct", lo que se haría, con lo acordado aquí; con "spec", con qué empezaría: lo conversado y las decisiones pendientes. ${said}`,
        ),
      })
      .strict(),
  },
  'request.decide': {
    summary:
      'Decide el pedido de esta conversación, a nombre de la persona y en el momento, solo cuando ella dice qué hacer («hazlo directo», «pide el spec», «no lo hagamos porque…»). Queda una tarjeta con lo que se hizo.',
    input: z
      .object({
        how: z
          .enum(['direct', 'spec', 'redirect', 'decline'])
          .describe(
            '"direct": se hace ya, sin un spec; "spec": empieza su spec, solo en un pedido grande; "redirect": se rehace la propuesta con otro enfoque, solo en uno que espera la aprobación del equipo; "decline": no se hace',
          ),
        text: words
          .optional()
          .describe(
            `Con "direct" y "spec", lo que se acordó en esta conversación, si algo se acordó. ${said}. Con "redirect", cómo hacerlo. Con "decline", el motivo, con las palabras de la persona: le llega a quien hizo el pedido`,
          ),
      })
      .strict()
      .refine((x) => x.text !== undefined || x.how === 'direct' || x.how === 'spec', { message: 'falta `text`: el enfoque o el motivo' }),
  },
  'request.message': {
    summary:
      'Le escribe a quien hizo el pedido, a nombre del equipo: una pregunta sobre un dato que falta, o un aviso. Le llega en su pedido y por correo. Deja una tarjeta con el mensaje, que sale con el clic de la persona; con `now`, sale en el momento.',
    input: z
      .object({
        text: words.describe('El mensaje, en las palabras de alguien que usa la aplicación: sin archivos, código ni términos técnicos'),
        now: z.boolean().optional().describe('Solo si quien te escribe te pidió enviarlo'),
      })
      .strict(),
  },
} as const;

export const REQUEST_CHAT_ACTION_OF = {
  'request.propose': { action: 'request-propose', card: true },
  'request.decide': { action: 'request-decide', card: true },
  'request.message': { action: 'request-message', card: true },
} as const;

// A request's id in the chat: P-12.
export const REQUEST_ITEM = /^P-[1-9]\d{0,8}$/;

export const isRequestItem = (item: string) => REQUEST_ITEM.test(item);
