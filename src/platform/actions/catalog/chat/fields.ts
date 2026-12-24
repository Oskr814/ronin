import { z } from 'zod';
import { hasMention } from '@platform/actions/mention.js';

// What the chat's actions share (chat.ts and chat/page.ts).

const words = z.string().trim().min(1).max(4_000);

// What goes out as the person where others read it (#1198): a comment, an
// answer, a review. It can mention who they said to.
export const published = words;

// What else it writes on someone's behalf: shown whole on the card.
export const text = words.refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' });

export const app = z.string().trim().min(1).max(80).describe('La aplicación, si el repositorio tiene varias');

// What a delegation takes with it: the agent that does the work never reads the conversation.
export const agreed = text.describe(
  'Lo que se acordó en esta conversación sobre el issue, para quien lo implemente, que no la lee: alcance, decisiones con su motivo, lo que queda fuera y lo que sigue abierto, sin repetir el issue. Como decidido, solo lo que la persona dijo o aceptó; lo que propusiste sin respuesta va como abierto. Se publica en el issue: sin nada privado ni ajeno a él. Si no se acordó nada, no va',
);

// A repository, as people name it.
export const repoName = z
  .string()
  .regex(/^[\w.-]+\/[\w.-]+$/)
  .describe('El repositorio, como dueño/nombre');

// One line of a gap, whatever breaks it came with.
export const gapLine = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .transform((s) => s.replace(/\s+/g, ' '));

// What a read names (#959): an issue or a PR, and a file in a repository.
export const itemRef = z
  .string()
  .trim()
  .regex(/^(?:[\w.-]+\/[\w.-]+)?#\d+$/, { message: 'va como #27, o dueño/nombre#27 para otro repositorio' })
  .describe('#27 en este repositorio, o dueño/nombre#27 en otro');

// read.item also names an issue of the workspace's tracker by its key (#1124).
const trackerKey = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

export const readRef = z
  .string()
  .trim()
  .regex(/^(?:(?:[\w.-]+\/[\w.-]+)?#\d+|[A-Za-z][A-Za-z0-9_]*-\d+)$/, {
    message: 'va como #27, dueño/nombre#27 para otro repositorio, o la clave de un issue del tracker (PROJ-12)',
  })
  .describe('#27 en este repositorio, dueño/nombre#27 en otro, o la clave de un issue de Jira o Linear (PROJ-12)');

export const isTrackerKey = (ref: string) => trackerKey.test(ref);

export const repoPath = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), { message: 'una ruta dentro del repositorio' })
  .describe('La ruta del archivo en el repositorio');
