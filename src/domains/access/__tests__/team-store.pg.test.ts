import { describe, expect, it } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import { recipientsFor } from '@platform/notify/notifications.js';
import { readMember, readTeam, removeMember, setDefaultRole, withMember } from '../team-store.js';
import { permsFor } from '../team.js';
import { seedTeam } from '../testing.js';
import type { Member } from '../types.js';

// The team in the database (#663), written one person at a time (#834).
// Invented people.
describe('the team in the database', () => {
  const db = useTestDb(['team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users']);
  const PEOPLE: Record<string, Member> = {
    'ana-dev': {
      name: 'Ana',
      email: 'ana@example.com',
      role: 'admin',
      addedBy: 'carla',
      addedAt: '2026-11-01T10:00:00.000Z',
      notify: { 'acme/tienda': ['bloqueo'] },
    },
    'beto-qa': {
      email: 'beto@example.com',
      repos: { 'acme/tienda': { role: 'reuniones', desplegar: true } },
      // #713: their role in a workspace, for its repos without their own.
      workspaces: { default: { role: 'lectura' } },
      linear: { 'acme/tienda': { id: 'u1', name: 'Beto' } },
    },
  };

  it('changes one person and takes another out, keeping the person, and reads permissions as before', async () => {
    await seedTeam({ people: PEOPLE, workspaceDefaults: { default: 'lectura' } });

    await removeMember('ana-dev');
    await withMember('beto-qa', (m) => {
      m.name = 'Beto QA';
    });
    const team = await readTeam();

    expect(Object.keys(team.people)).toEqual(['beto-qa']);
    expect(team.people['beto-qa']!.name).toBe('Beto QA');
    expect(permsFor(team, 'beto-qa', 'acme/tienda', 'default')).toEqual({ notas: true, aprobar: true, acciones: false, desplegar: true });
    expect(permsFor(team, 'beto-qa', 'acme/web', 'default')).toEqual({ notas: false, aprobar: false, acciones: false, desplegar: false });
    expect(team.workspaceDefaults).toEqual({ default: 'lectura' });
    expect((await db().selectFrom('users').select('name').execute()).map((u) => u.name).sort()).toEqual(['Ana', 'Beto QA']);
  });

  it('changes nobody who is not in the team, unless asked to add them', async () => {
    const fn = (m: Member) => {
      m.role = 'admin';
    };

    const missing = await withMember('nadie', fn);
    const added = await withMember('nueva', fn, { create: true });

    expect(missing).toBeNull();
    expect(added).not.toBeNull();
    expect(await readMember('nadie')).toBeUndefined();
    expect(await readMember('nueva')).toEqual({ role: 'admin' });
  });

  it('is the same person «Mis cuentas» and the model know by their GitHub login', async () => {
    const { id } = await db().insertInto('users').values({ name: 'ana-dev' }).returning('id').executeTakeFirstOrThrow();
    await db().insertInto('identity_accounts').values({ user_id: id, integration: 'github', site: '', external_id: 'ana-dev', login: 'ana-dev' }).execute();

    await seedTeam({ people: { 'ana-dev': { role: 'admin' } } });

    const member = await db().selectFrom('team_members').select('user_id').where('login', '=', 'ana-dev').executeTakeFirstOrThrow();
    expect(member.user_id).toBe(id);
    expect(await readMember('ana-dev')).toEqual({ role: 'admin' });
  });

  it('sends each one the emails they chose, from the base', async () => {
    await seedTeam({ people: PEOPLE });

    const to = await recipientsFor('acme/tienda', undefined, 'bloqueo');

    expect(to.split(', ')).toContain('ana@example.com');
    expect(to).not.toContain('beto@example.com');
  });

  it('never loses a change when two happen at once to the same person', async () => {
    await seedTeam({ people: PEOPLE });

    await Promise.all([
      withMember('beto-qa', (m) => {
        m.workspaces = { ...m.workspaces, contoso: { role: 'todo' } };
      }),
      withMember('beto-qa', (m) => {
        m.workspaces = { ...m.workspaces, fabrikam: { role: 'ninguno' } };
      }),
      setDefaultRole('contoso', 'lectura'),
      setDefaultRole('fabrikam', 'ninguno'),
    ]);
    const team = await readTeam();

    expect(team.people['beto-qa']!.workspaces).toEqual({ default: { role: 'lectura' }, contoso: { role: 'todo' }, fabrikam: { role: 'ninguno' } });
    expect(team.workspaceDefaults).toEqual({ contoso: 'lectura', fabrikam: 'ninguno' });
  });
});
