import { z } from 'zod';
import { repoName } from './fields.js';

// Whether there's an issue already, in the tracker of its workspace (#1294).
export const ISSUE_READ_ACTIONS = {
  'read.issues': {
    summary:
      'Busca issues por palabras en el tracker del workspace de un repositorio que la persona ve en ronin (GitHub Issues, Linear o Jira): su clave, su título, su estado y su enlace. Después, lee el que haga falta con read.item. Solo lee. Se hace en el momento.',
    input: z
      .object({
        query: z.string().trim().min(2).max(200).describe('Las palabras clave'),
        repo: repoName.optional().describe('Sin él, el de esta conversación'),
      })
      .strict(),
  },
};
