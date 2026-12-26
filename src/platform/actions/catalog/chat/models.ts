import { z } from 'zod';
import { repoName } from './fields.js';

// What a delegated work can run with, read and chosen from the chat (#1137):
// the same as Modelo in Delegar a ronin (apps/api/dashboard/chat/actions/run-models.ts).

export const MODEL_READ_ACTIONS = {
  'read.models': {
    summary:
      'Lee con qué se puede delegar un trabajo en un repositorio donde la persona puede delegar, como Modelo en Delegar a ronin: los agentes de su workspace, los niveles de cada uno con su modelo y esfuerzo, los otros modelos de su cuenta, y lo que corre por defecto. Solo lee. Se hace en el momento.',
    input: z.object({ repo: repoName.optional().describe('El repositorio donde se trabaja, como dueño/nombre; sin él, el de esta conversación') }).strict(),
  },
} as const;

export const MODEL_READ_ACTION_OF = { 'read.models': null } as const;

export const delegateRun = z
  .object({
    agent: z.string().trim().min(1).max(40).describe('El `agent` que da read.models'),
    level: z.enum(['fast', 'balanced', 'advanced', 'ultra']).optional().describe('Uno de sus niveles'),
    model: z.string().trim().min(1).max(200).optional().describe('El `model` de uno de los que da read.models, en lugar de un nivel'),
  })
  .strict()
  .refine((run) => (run.level === undefined) !== (run.model === undefined), { message: 'lleva `level` o `model`, uno de los dos' })
  .describe('Con qué corre todo el trabajo, solo si la persona lo dijo: léelo antes con read.models. Sin él, lo del workspace');
