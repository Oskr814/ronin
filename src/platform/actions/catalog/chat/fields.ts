import { z } from 'zod';
import { hasMention } from '@platform/actions/mention.js';

// What the chat's actions share (chat.ts and chat/page.ts).

// What it writes on someone's behalf: shown whole on the card.
export const text = z
  .string()
  .trim()
  .min(1)
  .max(4_000)
  .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' });

export const app = z.string().trim().min(1).max(80).describe('La aplicación, si el repositorio tiene varias');
