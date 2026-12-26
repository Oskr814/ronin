import { describe, expect, it } from 'vitest';
import { personHistory } from '../person-history.js';
import type { PortalRequest } from '../types.js';

const at = (hour: number) => `2026-12-20T${String(hour).padStart(2, '0')}:00:00.000Z`;
const request = (over: Partial<PortalRequest>) => ({ createdAt: at(1), messages: [], ...over }) as unknown as PortalRequest;

describe('what happened to a request, for the person who asked (#1467)', () => {
  it('goes from when they asked to when it reached the application', () => {
    const r = request({
      messages: [{ id: 2, from: 'person', text: '', images: [], answers: [], at: at(2) }],
      prototypes: [{ round: 1, summary: '', messageId: 3, at: at(3) }],
      decision: { kind: 'approved', at: at(4) },
      devDecision: { kind: 'review', by: 'ana-dev', at: at(5) },
      deployed: { at: at(7) },
    } as unknown as Partial<PortalRequest>);

    const history = personHistory(r);

    expect(history.map((h) => h.step)).toEqual(['opened', 'answered', 'proposed', 'approved', 'accepted', 'deployed']);
  });

  it('never says who of the team decided', () => {
    const r = request({ devDecision: { kind: 'deploy', by: 'ana-dev', at: at(5) } } as unknown as Partial<PortalRequest>);

    const said = JSON.stringify(personHistory(r));

    expect(said).not.toContain('ana-dev');
  });
});
