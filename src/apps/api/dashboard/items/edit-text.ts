import { bodyKeepsWhatItMust, HELP_FOOTER_MARKER, WORK_REF_MARKER } from '@platform/integrations/contract/change-body.js';

// What a new title or description asked from the chat (#1198) can't do. The
// chat's agent writes it whole from what it read, so it isn't taken where it
// didn't read all of it, nor without what ronin keeps in a pull request of
// its own: the line that ties it to its work, and its footer.

// As much of a description as the chat reads (chat/actions/reads.ts, domains/chat/turn.ts).
export const MAX_READ = 12_000;

export interface TextEdit {
  title?: string;
  body?: string;
}

const isRonins = (body: string) => body.includes(WORK_REF_MARKER) || body.includes(HELP_FOOTER_MARKER);

// Why it isn't done, for ronin to correct it; null when it can be.
export function refusedEdit(current: string, { body }: TextEdit): string | null {
  if (body === undefined) return null;
  if (current.length > MAX_READ)
    return 'La descripción es más larga de lo que se lee en el chat: cambiarla desde aquí perdería el final. Se edita en su integración.';

  const lost = isRonins(current) ? bodyKeepsWhatItMust(current, body) : null;

  return lost && `No se cambió: ${lost}.`;
}
