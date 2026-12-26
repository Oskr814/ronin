import type { Advance } from './advance.js';
import type { PortalRequest } from './types.js';

// What happened to a request, as the person who asked sees it (#1467): the
// steps they know of, oldest first, each with when. Never who of the team
// did it, nor the issue, the pull request or the runs.

export type PersonStep =
  | 'opened'
  | 'answered'
  | 'confirmed'
  | 'skipped'
  | 'proposed'
  | 'reproduced'
  | 'approved'
  | 'passed'
  | 'redirected'
  | 'accepted'
  // Being made, and made: the team reviews it (#1467).
  | 'started'
  | 'reviewing'
  | 'done'
  | 'resolved'
  | 'declined'
  | 'cancelled'
  | 'deployed';

export interface PersonHistoryEntry {
  step: PersonStep;
  at: string;
}

export function personHistory(r: PortalRequest, advance: Advance | null = null): PersonHistoryEntry[] {
  const out: PersonHistoryEntry[] = [{ step: 'opened', at: r.createdAt }];
  const add = (step: PersonStep, at: string) => out.push({ step, at });

  for (const m of r.messages) {
    if (m.answers) add('answered', m.at);
    if (m.confirmed) add('confirmed', m.at);
    if (m.skipped) add('skipped', m.at);
  }
  for (const p of r.prototypes ?? []) add('proposed', p.at);
  for (const p of r.bug?.reproductions ?? []) if (p.reproduced) add('reproduced', p.at);
  for (const x of r.redirects ?? []) add('redirected', x.at);
  if (r.decision) add(r.decision.kind === 'approved' ? 'approved' : 'passed', r.decision.at);
  if (r.devDecision?.kind === 'deploy' || r.devDecision?.kind === 'review') add('accepted', r.devDecision.at);
  if (advance?.startedAt) add('started', advance.startedAt);
  if (advance?.reviewedAt) add('reviewing', advance.reviewedAt);
  for (const e of r.events ?? []) {
    if (e.kind === 'closed') add(e.status, e.at);
    if (e.kind === 'cancelled' || e.kind === 'expired') add('cancelled', e.at);
  }
  if (r.deployed) add('deployed', r.deployed.at);

  // Stable: at the same instant, the order above.
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
