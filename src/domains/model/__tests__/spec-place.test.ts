import { describe, expect, it, vi } from 'vitest';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { appendSpecLinks } from '../writes-tracker.js';

// A spec approved in ronin, left to the tracker to group its work by (#1141).

const ref: ExternalRef = { connectionId: 'c1', kind: 'work', id: 'ENG-12' };
const links = '- [El spec, aprobado en ronin](https://ronin.example.test/default/issues/ENG-12)';
const place = { spec: { title: 'Descuentos', summary: '', link: 'https://ronin.example.test/default/issues/ENG-12', files: [] }, key: 'spec:s1' };

function tracker(placeSpec?: IssuesIntegration['placeSpec']) {
  let body = 'Lo que pidió la persona.';
  const issues = {
    get: async () => ({ body }),
    updateBody: async (_ref: unknown, next: string) => void (body = next),
    ...(placeSpec ? { placeSpec } : {}),
  } as unknown as IssuesIntegration;

  return { issues, body: () => body };
}

describe('the spec of a work approved in ronin, on its tracker (#1141)', () => {
  it('goes to the project or epic the tracker makes, and the issue links to it', async () => {
    // Arrange
    const placeSpec = vi.fn(async () => ({ url: 'https://linear.app/northwind/project/p1' }));
    const { issues, body } = tracker(placeSpec);

    // Act
    await appendSpecLinks(issues, ref, links, place);

    // Assert
    expect(placeSpec).toHaveBeenCalledWith(ref, place.spec, 'spec:s1');
    expect(body()).toBe(`Lo que pidió la persona.\n\n## Spec\n\n${links}\n`);
  });

  it('is only the link in the issue on a tracker that groups nothing', async () => {
    // Arrange
    const { issues, body } = tracker();

    // Act
    await appendSpecLinks(issues, ref, links, place);

    // Assert
    expect(body()).toBe(`Lo que pidió la persona.\n\n## Spec\n\n${links}\n`);
  });
});
