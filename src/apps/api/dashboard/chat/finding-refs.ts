import { z } from 'zod';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { getFinding } from '@domains/review/findings/store.js';
import type { ChatRef, FindingRef } from '@domains/chat/types.js';

// A finding added to the chat (#1149, part 3): the page says which one and
// shows the lines around it; the rest is read from the finding kept, so
// what the agent reads is what ronin found, not what the page sent.

const MAX_AROUND = 4_000;

export const findingRef = z.strictObject({
  kind: z.literal('finding'),
  id: z.uuid(),
  pr: z.number().int().positive(),
  path: z.string().max(500).optional(),
  side: z.enum(['new', 'old']).optional(),
  from: z.number().int().positive().optional(),
  to: z.number().int().positive().optional(),
  finding: z.string().max(40).optional(),
  title: z.string().max(300).optional(),
  text: z.string().max(2_000).optional(),
  snippet: z.string().max(300).optional(),
  sha: z.string().max(64).optional(),
  around: z.string().max(MAX_AROUND).optional(),
});

export const GONE_FINDING = 'Ese hallazgo ya no está: quítalo del mensaje.';

// Each finding of the message, as it's kept in the repo's PR; one that isn't there is refused.
export async function withFindings(db: Db, repo: string, refs: ChatRef[]): Promise<ChatRef[]> {
  return Promise.all(
    refs.map(async (r) => {
      if (r.kind !== 'finding') return r;

      const f = await getFinding(db, { repo, pr: r.pr, id: r.id });
      if (!f) throw new DomainError(GONE_FINDING, { status: 409 });

      const ref: FindingRef = {
        kind: 'finding',
        id: f.id,
        pr: f.pr,
        path: f.path,
        side: f.side,
        from: f.lineFrom,
        to: f.lineTo,
        finding: f.kind,
        title: f.title,
        text: f.text,
        ...(f.fix ? { fix: f.fix } : {}),
        ...(f.fixCode ? { fixCode: f.fixCode } : {}),
        ...(f.snippet ? { snippet: f.snippet } : {}),
        sha: f.seenSha,
        ...(r.around ? { around: r.around } : {}),
      };

      return ref;
    }),
  );
}
