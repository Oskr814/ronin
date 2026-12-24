import { z } from 'zod';

// The last change made on the pull request and not sent yet, undone (#1146):
// Deshacer el último, in Archivos. Offered to the chat only
// (apps/api/dashboard/chat/actions/undo.ts).

export const UNDO_CHAT_ACTIONS = {
  'changes.undo': {
    summary:
      'Pide deshacer el último cambio sin enviar del pull request, como Deshacer el último en Archivos: solo ese, y solo si es de la persona. Pídelo únicamente si te lo pide, y no edites archivos en ese mismo turno. Se hace apenas termina tu respuesta: `change` dice cuál es. Lo que ya se envió no se deshace así.',
    input: z.object({}).strict(),
  },
} as const;

export const UNDO_CHAT_ACTION_OF = {
  'changes.undo': { action: 'undo-change', card: false },
} as const;
