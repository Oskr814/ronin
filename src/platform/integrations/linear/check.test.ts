import { describe, expect, it } from 'vitest';
import { checkLinearKey } from './check.js';
import type { LinearTransport } from './client.js';

const answers =
  (status: number, body: unknown): LinearTransport =>
  async () => ({ status, headers: { get: () => null }, body });

describe('checkLinearKey', () => {
  it('says whose key it is, its organization and its teams', async () => {
    const data = {
      viewer: { name: 'Ana' },
      organization: { name: 'Northwind', urlKey: 'northwind' },
      teams: { nodes: [{ id: 't1', key: 'ENG', name: 'Ingeniería' }] },
    };

    const check = await checkLinearKey('lin_inventada', answers(200, { data }));

    expect(check).toEqual({ ok: true, user: 'Ana', org: data.organization, teams: data.teams.nodes });
  });

  it("says in words that Linear doesn't take it, or what it answered", async () => {
    const refused = await checkLinearKey('lin_mala', answers(401, { errors: [{ message: 'no' }] }));
    const down = await checkLinearKey('lin_inventada', answers(503, null));

    expect(refused).toEqual({ ok: false, error: 'Linear no reconoce la key' });
    expect(down).toMatchObject({ ok: false, error: expect.stringContaining('503') });
  });
});
