import { getDb } from '@platform/db/db.js';
import { lineTextIn } from './findings/anchor.js';
import { shownOf } from './findings/from-review.js';
import { listFindings, saveFindings, withdrawFindings } from './findings/store.js';
import { branchFilesAt } from './present/local-files.js';
import type { ShowConfirmed } from './publish.js';
import type { ReviewCandidate } from './types.js';

// The findings a review shows as it confirms them (#1470), before it ends.
// Its output has the last word: what it no longer says is withdrawn. If the
// review fails halfway there's no output, and what it confirmed stays.

export interface Confirmed {
  show: ShowConfirmed;
  // Once the output is saved, with the ids it left.
  settle(left: Array<string | null>): Promise<void>;
}

export function confirmedOn(candidate: Pick<ReviewCandidate, 'baseRefName' | 'headSha'>, key: { repo: string; pr: number; headSha: string }): Confirmed {
  const added = new Set<string>();
  // The ones there before: said again by this review, but not its to withdraw.
  let before: Set<string> | null = null;

  return {
    async show(finding) {
      const db = getDb();
      before ??= new Set((await listFindings(db, key.repo, key.pr)).map((f) => f.id));

      const files = await branchFilesAt(candidate.baseRefName, candidate.headSha, [finding.path]);
      const saved = await saveFindings(db, { ...key, origin: 'reading', findings: [shownOf(finding)], lineText: lineTextIn(files) });
      const id = saved.ids[0];
      if (id && !before.has(id)) added.add(id);

      return Boolean(id);
    },

    async settle(left) {
      const gone = [...added].filter((id) => !left.includes(id));
      if (gone.length) await withdrawFindings(getDb(), { repo: key.repo, pr: key.pr, ids: gone });
    },
  };
}
