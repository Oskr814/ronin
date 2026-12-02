import { describe, expect, it } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import { recipientsFor } from '@platform/notify/notifications.js';
import { readTeamDb } from '../team-store.js';
import { permsFor, readTeam, withTeam } from '../team.js';
import type { TeamFile } from '../types.js';

// The team in the database (#663), the same TeamFile as people.json was.
// Invented people.
describe('the team in the database', () => {
  const db = useTestDb(['team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users']);
  const TEAM: TeamFile = {
    people: {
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
        repos: { 'acme/tienda': { set: 'reuniones', desplegar: true } },
        // #713: their role in a workspace, for its repos without their own.
        workspaces: { default: { role: 'lectura' } },
        linear: { 'acme/tienda': { id: 'u1', name: 'Beto' } },
      },
    },
    entrada: 'lista',
    porDefecto: 'lectura',
  };

  it('changes and takes out people through withTeam, keeping the person, and reads permissions as before', async () => {
    await withTeam((team) => Object.assign(team, structuredClone(TEAM)));

    await withTeam((team) => {
      delete team.people['ana-dev'];
      team.people['beto-qa']!.name = 'Beto QA';
    });
    const team = await readTeam();

    expect(Object.keys(team.people)).toEqual(['beto-qa']);
    expect(team.people['beto-qa']!.name).toBe('Beto QA');
    expect(permsFor(team, 'beto-qa', 'acme/tienda')).toEqual({ notas: true, aprobar: true, acciones: false, desplegar: true });
    expect(permsFor(team, 'beto-qa', 'acme/web')).toEqual({ notas: false, aprobar: false, acciones: false, desplegar: false });
    expect(team.people['beto-qa']!.workspaces).toEqual({ default: { role: 'lectura' } });
    expect((await db().selectFrom('users').select('name').execute()).map((u) => u.name).sort()).toEqual(['Ana', 'Beto QA']);
  });

  it('is the same person «Mis cuentas» and the model know by their GitHub login', async () => {
    const { id } = await db().insertInto('users').values({ name: 'ana-dev' }).returning('id').executeTakeFirstOrThrow();
    await db().insertInto('identity_accounts').values({ user_id: id, integration: 'github', site: '', external_id: 'ana-dev', login: 'ana-dev' }).execute();

    await withTeam((team) => {
      team.people['ana-dev'] = { role: 'admin' };
    });

    const member = await db().selectFrom('team_members').select('user_id').where('login', '=', 'ana-dev').executeTakeFirstOrThrow();
    expect(member.user_id).toBe(id);
    expect((await readTeamDb(db())).people['ana-dev']).toEqual({ role: 'admin' });
  });

  it('sends each one the emails they chose, from the base', async () => {
    await withTeam((team) => Object.assign(team, structuredClone(TEAM)));

    const to = await recipientsFor('acme/tienda', undefined, 'bloqueo');

    expect(to.split(', ')).toContain('ana@example.com');
    expect(to).not.toContain('beto@example.com');
  });

  it('never loses a change when two happen at once', async () => {
    await withTeam((team) => Object.assign(team, structuredClone(TEAM)));

    await Promise.all([
      withTeam((team) => {
        team.people['ana-dev']!.name = 'Ana B.';
      }),
      withTeam((team) => {
        team.people['beto-qa']!.role = 'admin';
      }),
    ]);
    const team = await readTeam();

    expect([team.people['ana-dev']!.name, team.people['beto-qa']!.role]).toEqual(['Ana B.', 'admin']);
  });
});
