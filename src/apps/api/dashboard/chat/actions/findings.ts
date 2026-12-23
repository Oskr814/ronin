import { getDb } from '@platform/db/db.js';
import { filesContext } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { listFindings, reanchor } from '@domains/review/findings/store.js';
import { gravity } from '@domains/review/findings/types.js';
import { NO_PR } from './checks.js';

// What the chat reads of a pull request's findings (`read.findings`): the
// ones Archivos shows pending, placed on its head as the page places them,
// the gravest first. Without it, the agent only saw a finding the person
// added to the message, and «corrige los hallazgos» found nothing.

export async function readFindings(person: Person, id: string): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const ctx = await filesContext(person.access, id);
  if (!ctx) return { why: NO_PR };

  const db = getDb();
  const repo = ctx.entry.productRepo;
  const headSha = ctx.files.headSha || null;
  if (headSha && !ctx.files.error) await reanchor(db, { repo, pr: ctx.prNumber, headSha, files: ctx.files.files });

  const all = await listFindings(db, repo, ctx.prNumber);
  const pending = all.filter((f) => f.kind !== 'covered' && (f.status === 'open' || f.status === 'stale')).sort((a, b) => gravity(a.kind) - gravity(b.kind));
  const closed = all.filter((f) => f.kind !== 'covered' && (f.status === 'resolved' || f.status === 'fixed')).length;

  return {
    result: {
      pr: ctx.prNumber,
      head: headSha,
      findings: pending.map((f) => ({
        id: f.id,
        kind: f.kind,
        path: f.path,
        from: f.lineFrom,
        to: f.lineTo,
        ...(f.side === 'old' ? { side: 'old' } : {}),
        ...(f.snippet ? { snippet: f.snippet } : {}),
        title: f.title,
        text: f.text,
        ...(f.severity ? { severity: f.severity } : {}),
        ...(f.confidence ? { confidence: f.confidence } : {}),
        ...(f.fix ? { fix: f.fix } : {}),
        ...(f.fixCode ? { fixCode: f.fixCode } : {}),
        // Its line changed since and it wasn't found again: where it was, not where it is.
        ...(f.status === 'stale' ? { stale: true } : {}),
      })),
      closed,
    },
  };
}
