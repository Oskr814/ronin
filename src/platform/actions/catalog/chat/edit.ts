import { z } from 'zod';
import { hasMention } from '@platform/actions/mention.js';

// A pull request's state and text, and an issue's text (#1198). Going to a
// draft and back is the chip of its state too; the text, only the chat.

const title = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((s) => !/[\r\n]/.test(s), { message: 'va en una sola línea' })
  .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre' })
  .describe('El título nuevo; sin él, queda el que tiene');

// As long as what the chat reads of one: it's written again whole.
const body = z
  .string()
  .trim()
  .min(1)
  .max(12_000)
  .describe(
    'La descripción nueva, entera, en Markdown: reemplaza la que tiene. Parte de la que acabas de leer y conserva lo que no te pidieron cambiar, también las líneas ocultas `<!-- ronin… -->`, tal cual',
  );

const edit = z
  .object({ title: title.optional(), body: body.optional() })
  .strict()
  .refine((given) => given.title !== undefined || given.body !== undefined, { message: 'falta qué cambiar: title, body o los dos' });

export const EDIT_CHAT_ACTIONS = {
  'pr.draft': {
    summary:
      'Pide volver el pull request a borrador, como Volver a borrador: no se aprueba ni se mergea hasta que esté listo para review. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({}).strict(),
  },
  'pr.ready': {
    summary: 'Pide pasar el pull request de borrador a listo para review. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({}).strict(),
  },
  'pr.edit': {
    summary:
      'Pide cambiar el título o la descripción del pull request, a nombre de la persona. Antes de cambiar la descripción, léela con read.item. Se hace en el momento y queda una tarjeta con el texto entero.',
    input: edit,
  },
  'issue.edit': {
    summary:
      'Pide cambiar el título o la descripción del issue, a nombre de la persona. Antes de cambiar la descripción, léela con read.item. Se hace en el momento y queda una tarjeta con el texto entero.',
    input: edit,
  },
} as const;

export const EDIT_CHAT_ACTION_OF = {
  'pr.draft': { action: 'to-draft', card: true },
  'pr.ready': { action: 'to-ready', card: true },
  'pr.edit': { action: 'edit-pr', card: true },
  'issue.edit': { action: 'edit-issue', card: true },
} as const satisfies Record<keyof typeof EDIT_CHAT_ACTIONS, { action: string; card: true }>;
