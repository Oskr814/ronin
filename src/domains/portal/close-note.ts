import { listRequests, RONINS, updateRequest, type PortalRequest, type RequestStatus } from './requests.js';

// The reason the team gives closing a request's issue or PR from the
// tablero (#739), kept on the request until its work closes: then the
// person reads it in the reply (progress.ts, team-close.ts).

// The requests whose work is followed until it ends.
export const FOLLOWED: RequestStatus[] = [...RONINS, 'big'];

// With the team's reason, it goes in the middle, in their words.
export function closedReply(status: 'resolved' | 'declined', note: string): string {
  return status === 'declined'
    ? `El equipo de desarrollo revisó tu pedido y decidió no hacerlo por ahora:\n\n${note}\n\nSi necesitas algo más, puedes enviar un pedido nuevo.`
    : `El equipo de desarrollo resolvió tu pedido:\n\n${note}`;
}

// The open request behind an issue, a work or a PR: closing it not planned
// answers someone in the portal, who gets the reason (#739).
export async function requestBehind(repo: string, ref: { issue?: number; work?: string; pr?: number }): Promise<PortalRequest | null> {
  return (
    (await listRequests()).find(
      (r) =>
        r.repo === repo &&
        FOLLOWED.includes(r.status) &&
        ((ref.issue !== undefined && r.issue?.number === ref.issue) ||
          (ref.work !== undefined && r.work?.ref.id === ref.work) ||
          (ref.pr !== undefined && r.pr === ref.pr)),
    ) ?? null
  );
}

// The reason written when closing the PR from the tablero, kept on the open
// request of that issue or PR until its work closes. Before the work is
// closed, so it's there when the portal sees it closed. Null when no open
// request is behind it.
export async function noteClosing(repo: string, ref: { issue?: number; work?: string; pr?: number }, text: string, by: string): Promise<number | null> {
  const request = await requestBehind(repo, ref);
  if (!request) return null;

  await updateRequest(request.number, (r) => {
    r.closeNote = { text, by, at: new Date().toISOString() };
  });

  return request.number;
}

// Takes it back, when closing failed: the request stays open.
export async function dropCloseNote(n: number): Promise<void> {
  await updateRequest(n, (r) => {
    delete r.closeNote;
  });
}
