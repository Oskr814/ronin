import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { createUser, findUserByLogin } from '@domains/access/accounts.js';
import { alignWithAccounts } from '@domains/access/dashboard-accounts.js';
import { readTeam } from '@domains/access/team.js';
import { seedTeam } from '@domains/access/testing.js';
import { updateTeamUser } from '../users.js';

// One email per person (#663): their account's, the one they enter with and
// get ronin's emails at, changed only by an admin, never their own.
// Invented people.
describe.skipIf(!TEST_DATABASE_URL)('the email of a person of the team', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  beforeEach(async () => {
    setDb(db);
    for (const table of ['team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users', 'portal_users'] as const)
      await db.deleteFrom(table).execute();
    await createUser({ email: 'beto@example.com', name: 'Beto', grants: [], createdBy: 'carla-pm', login: 'beto-qa' });
    await createUser({ email: 'dana@example.com', name: 'Dana', grants: [], createdBy: 'carla-pm', login: 'dana-ops' });
    await seedTeam({
      people: {
        'carla-pm': { role: 'admin', email: 'carla@example.com' },
        'beto-qa': { email: 'beto@example.com' },
        'dana-ops': { email: 'viejo@example.com' },
      },
    });
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  it("an admin changes someone else's, and with it the one their account enters with", async () => {
    await updateTeamUser('carla-pm', 'beto-qa', { email: 'Beto.Nuevo@Example.com' }, [], []);

    expect((await findUserByLogin('beto-qa'))?.email).toBe('beto.nuevo@example.com');
    expect((await readTeam()).people['beto-qa']!.email).toBe('beto.nuevo@example.com');
  });

  it('never their own, nor one another account has: and then nothing changes', async () => {
    const own = updateTeamUser('carla-pm', 'carla-pm', { email: 'otro@example.com' }, [], []);
    const taken = updateTeamUser('carla-pm', 'beto-qa', { email: 'dana@example.com' }, [], []);

    await expect(own).rejects.toThrow(/tu propio correo/);
    await expect(taken).rejects.toThrow(/Ya hay una cuenta/);
    expect((await findUserByLogin('beto-qa'))?.email).toBe('beto@example.com');
    expect((await readTeam()).people['beto-qa']!.email).toBe('beto@example.com');
  });

  it('at the start, each one gets their account’s email, and their name', async () => {
    const aligned = await alignWithAccounts();
    const team = await readTeam();

    expect(aligned).toEqual(['beto-qa', 'dana-ops']);
    expect([team.people['dana-ops']!.email, team.people['dana-ops']!.name, team.people['beto-qa']!.name]).toEqual(['dana@example.com', 'Dana', 'Beto']);
  });
});
