import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The team, the workspaces and the Registro, in the database (#831).
const db = useTestDb(['team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users', 'settings_log']);

vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();
  Object.assign(real.config, { githubToken: 'ronin', gmailUser: '' });
  Object.assign(real.config.dashboard, { url: 'https://ronin.example.com', admins: [], allowedUsers: [] });

  return { ...real, taskEnvModel: () => undefined, taskEnvEffort: () => undefined, taskDefaultModel: () => undefined };
});
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { readSettingsLog } = await import('../settings.js');
const { withTeam } = await import('@domains/access/team.js');
const { seedWorkspace } = await import('@domains/model/testing.js');
const { setRepoRole, setWorkspaceDefault, setWorkspaceRole, workspaceAccessView } = await import('../access.js');

// One workspace, default, with every repo, which it lists by name.
const SC = 'northwind/shoppingcart';
const BM = 'Contoso/contoso';
const ENTRIES = [
  { productRepo: SC, productRepoPath: '/sc', deploy: { prerelease: false, selective: false } },
  { productRepo: BM, productRepoPath: '/bm' },
];
// GitHub: ana can push to shoppingcart only.
const fetchMock = vi.fn(async (url: string) => {
  const m = /repos\/(.+)\/collaborators\/(.+)\/permission/.exec(String(url));
  if (m && m[1] === SC && m[2] === 'ana') return new Response(JSON.stringify({ permission: 'write', role_name: 'write' }), { status: 200 });
  return new Response('', { status: 404 });
});
const write = (team: object) => withTeam((current) => Object.assign(current, structuredClone(team)));

interface View {
  workspace: { slug: string; name: string };
  repos: string[];
  deploys: boolean;
  default: string;
  people: Array<{
    login: string;
    admin: boolean;
    role: string | null;
    desplegar: boolean;
    repos: Array<{ repo: string; github: string | null; role: string; desplegar: boolean; own: Record<string, unknown> }>;
  }>;
}

beforeAll(() => seedWorkspace(db(), ENTRIES));

beforeEach(() => {
  process.env.DASHBOARD_ADMINS = 'jefa';
  vi.stubGlobal('fetch', fetchMock);
});

describe("a workspace's Acceso (#713)", () => {
  it('lists the admins and the team, each with their role there, the default for who has none, and what GitHub gives in each repo', async () => {
    await write({ porDefecto: 'reuniones', people: { ana: { repos: { [BM]: { hidden: true } } }, luis: { workspaces: { default: { role: 'lectura' } } } } });

    const view = (await workspaceAccessView('default', ENTRIES)) as View;

    expect(view).toMatchObject({ workspace: { slug: 'default', name: 'ronin' }, repos: [BM, SC], deploys: true, default: 'reuniones' });
    expect(view.people.map((p) => [p.login, p.admin, p.role])).toEqual([
      ['ana', false, null],
      ['jefa', true, null],
      ['luis', false, 'lectura'],
    ]);
    expect(view.people[0].repos).toEqual([
      { repo: BM, github: null, role: 'ninguno', desplegar: false, own: { role: 'ninguno' } },
      { repo: SC, github: 'write', role: 'reuniones', desplegar: false, own: {} },
    ]);
  });

  it("sets someone's role and deploy in the workspace, a repo's own over it, and the default, each in the Registro", async () => {
    await write({ people: { ana: { repos: { [BM]: { set: 'lectura', desplegar: true } } } } });

    await setWorkspaceRole('jefa', 'default', { login: 'ana', role: 'reuniones', desplegar: true }, ENTRIES);
    await setRepoRole('jefa', 'default', { login: 'ana', repo: BM, role: null }, ENTRIES);
    await setRepoRole('jefa', 'default', { login: 'ana', repo: SC, role: 'ninguno' }, ENTRIES);
    const view = (await setWorkspaceDefault('jefa', 'default', { role: 'lectura' }, ENTRIES)) as View;

    const ana = view.people.find((p) => p.login === 'ana')!;
    expect([ana.role, ana.desplegar, view.default]).toEqual(['reuniones', true, 'lectura']);
    expect(ana.repos.map((r) => [r.repo, r.role, r.desplegar, r.own])).toEqual([
      [BM, 'reuniones', true, { desplegar: true }],
      [SC, 'ninguno', false, { role: 'ninguno' }],
    ]);
    expect((await readSettingsLog()).map((e) => [e.what, e.from, e.to])).toEqual([
      ['Acceso · ronin · rol por defecto', 'Todo', 'Lectura'],
      [`Acceso · ronin · @ana · ${SC}`, 'como el workspace', 'Sin acceso'],
      [`Acceso · ronin · @ana · ${BM}`, 'Lectura, despliega', 'como el workspace, despliega'],
      ['Acceso · ronin · @ana', 'Todo (por defecto)', 'Reuniones + desplegar'],
    ]);
  });

  it("refuses a role that doesn't exist, an admin, someone not on the list, a repo of another workspace and a workspace that isn't there", async () => {
    await write({ people: { ana: {} } });

    const errors = await Promise.all(
      [
        setWorkspaceRole('jefa', 'default', { login: 'ana', role: 'jefa' }, ENTRIES),
        setWorkspaceRole('jefa', 'default', { login: 'jefa', role: 'todo' }, ENTRIES),
        setWorkspaceRole('jefa', 'default', { login: 'nadie', role: 'todo' }, ENTRIES),
        setRepoRole('jefa', 'default', { login: 'ana', repo: 'northwind/otro', role: 'todo' }, ENTRIES),
        workspaceAccessView('contoso', ENTRIES),
      ].map((p) =>
        p.then(
          () => '',
          (error: Error) => error.message,
        ),
      ),
    );

    expect(errors).toEqual([
      'Ese rol no existe.',
      'Es administrador: tiene todo en todos los workspaces.',
      'Esa persona no está en la lista.',
      'northwind/otro no está en ronin.',
      'No hay un workspace contoso.',
    ]);
  });
});
