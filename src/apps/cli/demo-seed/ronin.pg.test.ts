import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '@platform/config/config.js';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { readinessBySlug } from '@platform/integrations/registry/credentials.js';
import { findUserByEmail } from '@domains/access/accounts.js';
import { verifyPassword } from '@domains/access/password.js';
import { readMember } from '@domains/access/team-store.js';
import { claudeAccountToken } from '@platform/claude/claude-tokens.js';
import { accountName } from '@platform/claude/claude-usage.js';
import { loadSeed } from './world.js';
import { DEMO_ACCOUNTS, DEMO_CLAUDE_TOKEN, DEMO_WORKSPACE, seedRonin } from './ronin.js';

// The demo's ronin (#1018): its workspace, ready to work, and its two
// accounts, as `demo-seed ronin` leaves the database after migrate.

const KEY = 'clave-de-la-demo';
const mutable = config as unknown as { connectionsKey: string };

describe.skipIf(!TEST_DATABASE_URL)('demo-seed ronin', () => {
  const db = useTestDb([
    'events',
    'workspace_agents',
    'projects',
    'workspace_slug_aliases',
    'workspaces',
    'connections',
    'portal_users',
    'team_members',
    'person_accounts',
    'identity_accounts',
    'users',
  ]);

  beforeEach(() => {
    mutable.connectionsKey = KEY;
  });

  it('deja el workspace listo, con el repositorio, y las dos cuentas', async () => {
    const seed = loadSeed();

    await seedRonin(db(), seed, { githubToken: 'ghp_demo_ronin' });

    const readiness = await readinessBySlug(db(), KEY, DEMO_WORKSPACE.slug);
    const project = await db().selectFrom('projects').select(['repo']).execute();
    const admin = await findUserByEmail('persona@gmail.com');
    const lectura = await findUserByEmail('lectura@gmail.com');
    expect(readiness).toEqual({ ready: true, missing: [] });
    expect(project.map((p) => p.repo)).toEqual([seed.repo.fullName]);
    expect(await claudeAccountToken(accountName(config.claudeConfigDir))).toBe(DEMO_CLAUDE_TOKEN);
    expect(admin?.login).toBe('demo-admin');
    expect(await verifyPassword('demo-admin-1234', admin!.passwordHash!)).toBe(true);
    expect((await readMember('demo-admin', db()))?.role).toBe('admin');
    expect(lectura?.login).toBe('demo-lectura');
    expect(await verifyPassword('demo-lectura-1234', lectura!.passwordHash!)).toBe(true);
    expect((await readMember('demo-lectura', db()))?.workspaces).toEqual({ [DEMO_WORKSPACE.slug]: { role: 'lectura' } });
    expect(DEMO_ACCOUNTS.map((a) => a.login)).toEqual(['demo-admin', 'demo-lectura']);
  });

  it('una segunda vez lo dice y no crea nada más', async () => {
    const seed = loadSeed();
    const said: string[] = [];
    await seedRonin(db(), seed, { githubToken: 'ghp_demo_ronin' });
    const count = async () => ({
      workspaces: (await db().selectFrom('workspaces').select('id').execute()).length,
      projects: (await db().selectFrom('projects').select('id').execute()).length,
      connections: (await db().selectFrom('connections').select('id').execute()).length,
      accounts: (await db().selectFrom('portal_users').select('id').execute()).length,
      members: (await db().selectFrom('team_members').select('login').execute()).length,
    });
    const before = await count();

    await seedRonin(db(), seed, { githubToken: 'ghp_demo_ronin', log: (line) => said.push(line) });

    expect(await count()).toEqual(before);
    expect(before).toMatchObject({ workspaces: 1, projects: 1, accounts: 2, members: 2 });
    expect(said).toEqual([`La base ya tiene la demo sembrada (el workspace ${DEMO_WORKSPACE.slug} y sus cuentas): no se vuelve a sembrar.`]);
  });

  it('una base sembrada a medias lo dice y no sigue', async () => {
    const seed = loadSeed();
    await seedRonin(db(), seed, { githubToken: 'ghp_demo_ronin' });
    await db().deleteFrom('portal_users').where('email', '=', 'lectura@gmail.com').execute();

    const seeding = seedRonin(db(), seed, { githubToken: 'ghp_demo_ronin' });

    await expect(seeding).rejects.toThrow(/a medias/);
  });

  it('sin el token de ronin-demo no siembra nada', async () => {
    const seed = loadSeed();

    const seeding = seedRonin(db(), seed, { githubToken: '' });

    await expect(seeding).rejects.toThrow(/RONIN_DEMO_TOKEN/);
  });
});
