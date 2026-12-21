import { z } from 'zod';

// The page's preview as the chat reads it (#1082): its link and how it is.
// Offered where preview.up is, to who may ask for it: it only reads
// (apps/api/dashboard/chat/actions/preview-read.ts).

export const PREVIEW_READ_ACTIONS = {
  'read.preview': {
    summary:
      'Lee la preview del pull request: `status` (`starting` levantándose, `preparing` arriba y preparando los datos, `up` arriba, `paused` pausada, `failed` no levantó, con `error`, `stopping` bajándose, `down` abajo), `url` (el enlace que abre el chip de la preview, solo arriba), `app`, `sha` (el commit) y `since` (desde cuándo está así). Solo lee. Se hace en el momento.',
    input: z.object({}).strict(),
  },
} as const;

export const PREVIEW_READ_ACTION_OF = {
  'read.preview': { action: 'preview', card: false },
} as const;
