import { describe, it, expect, vi } from 'vitest';
import { useTestDb } from '../db/use-test-db.js';

// The team's emails and choices, in the database (#663; only there since #831).
const db = useTestDb(['team_members', 'users']);

vi.mock('../config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../config/config.js')>();
  Object.assign(real.config, { notifyTo: 'jefa@x.com' });

  return real;
});
vi.mock('../logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { defaultEvents, recipientsFor } = await import('./notifications.js');

const SC = 'northwind/shoppingcart';
const entry = { portal: { name: 'Northwind', apps: {}, notifyTo: ['ana@x.com', 'externo@x.com'] } };
// Each one as domains/access/team-store.ts writes them: a user with their email, and their place in the team.
const people = async (p: Record<string, { email?: string; notify?: Record<string, string[]> }>) => {
  for (const [login, person] of Object.entries(p)) {
    const { id } = await db()
      .insertInto('users')
      .values({ name: login, email: person.email ?? null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db()
      .insertInto('team_members')
      .values({ user_id: id, login, notify: JSON.stringify(person.notify ?? {}) })
      .execute();
  }
};

describe('recipientsFor', () => {
  it('works as before while nobody chose: portal.notifyTo, and NOTIFY_TO for blockers', async () => {
    expect(await recipientsFor(SC, entry, 'pedido-equipo')).toBe('ana@x.com, externo@x.com');
    expect(await recipientsFor(SC, entry, 'reunion')).toBe('ana@x.com, externo@x.com');
    expect(await recipientsFor(SC, entry, 'bloqueo')).toBe('jefa@x.com');
    expect(await recipientsFor(SC, undefined, 'pedido-revisar')).toBe('jefa@x.com');
  });

  it('counts a person whose email was on the list as subscribed, until they choose', async () => {
    await people({ ana: { email: 'ana@x.com' }, jefa: { email: 'Jefa@x.com' } });
    expect(defaultEvents('ana@x.com', entry)).toEqual(['pedido-equipo', 'pedido-revisar', 'pedido-prioritario', 'reunion']);
    expect(defaultEvents('jefa@x.com', entry)).toEqual(['bloqueo']);
    expect(await recipientsFor(SC, entry, 'pedido-equipo')).toBe('ana@x.com, externo@x.com');
  });

  it("follows what each one chose, and keeps the old addresses that are nobody's", async () => {
    await people({ ana: { email: 'ana@x.com', notify: { [SC]: ['bloqueo'] } }, luis: { email: 'luis@x.com', notify: { [SC]: ['pedido-equipo', 'bloqueo'] } } });
    expect(await recipientsFor(SC, entry, 'pedido-equipo')).toBe('luis@x.com, externo@x.com');
    expect(await recipientsFor(SC, entry, 'bloqueo')).toBe('ana@x.com, luis@x.com, jefa@x.com');
    expect(await recipientsFor('Contoso/contoso', undefined, 'pedido-equipo')).toBe('jefa@x.com');
  });

  it('falls back to NOTIFY_TO when nobody gets it', async () => {
    await people({ ana: { email: 'ana@x.com', notify: { [SC]: [] } }, jefa: { email: 'jefa@x.com', notify: { [SC]: [] } } });
    expect(await recipientsFor(SC, { portal: { name: 'x', apps: {}, notifyTo: ['ana@x.com'] } }, 'pedido-equipo')).toBe('jefa@x.com');
    expect(await recipientsFor(SC, entry, 'bloqueo')).toBe('jefa@x.com');
  });
});
