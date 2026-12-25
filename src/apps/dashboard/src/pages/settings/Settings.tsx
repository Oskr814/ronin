import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { type SettingsView, useSession, useSettingsView, useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { Installation, Log } from './Connections.js';
import { WorkspaceList, WorkspacePage } from './Workspaces.js';
import { Notifications, Profile } from './Profile.js';
import { Account } from './PortalAccount.js';
import { Repo, RepoList } from './Repos.js';
import { User, Users } from './Users.js';
import { Exploration, General, Previews } from './Values.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { ChangeContext, makeChange } from './parts.js';
import { TourProvider } from './components/Tour/TourProvider.js';
import { setupOf, stepsOfPage } from './components/Tour/setup.js';
import { accessKey } from './WorkspaceAccess.js';
import type {
  Access,
  Accounts as AccountsData,
  CodexAccounts,
  Connections as ConnectionsData,
  Integrations as IntegrationsData,
  LogEntry,
  Page,
  Portal,
  Repos,
  Team,
  User as UserData,
  Workspaces as WorkspacesData,
} from './model.js';

// Ajustes (#174): one page per section, like Linear's settings; each field
// saves when it's left. The shell draws its sidebar (Tu cuenta, and
// Administración for admins), routes /ajustes/<sección>[/…] and mounts the
// page again on each address, which reads it from useSettingsView(): so,
// as before, going to a section reads it again.

// What a section reads, besides the page's own data.
export interface Data {
  view: SettingsView;
  log?: LogEntry[];
  repos?: Repos;
  connections?: ConnectionsData;
  accounts?: AccountsData;
  // The Codex accounts (#1019): its card and its page.
  codex?: CodexAccounts;
  integrations?: IntegrationsData;
  workspaces?: WorkspacesData;
  // A workspace's Acceso (#713).
  access?: Access;
  team?: Team;
  user?: UserData;
  portal?: Portal;
  portalError?: string;
  // Usuarios' filter (todos, equipo, portal): the one the shell was asked for
  // (Pedidos del portal asks for the portal's), or the last one chosen.
  filter: string;
  chooseFilter(filter: string): void;
}

export function Settings() {
  const shell = useShell();
  const session = useSession();
  const snap = useSnapshot();
  const settingsView = useSettingsView();
  const [view] = useState(() => settingsView);
  const portalAdmin = session.portalAdmin;
  const { section: sec, login, account } = view;
  // Bumped after each change: the section is drawn again from what's saved.
  const [rev, setRev] = useState(0);
  const [kept, keep] = useViewState('settings.filter', 'todos');
  const [chosen, setChosen] = useState(false);
  useEffect(() => {
    if (view.filter) keep(view.filter);
  }, [view.filter, keep]);
  const filter = chosen ? kept : (view.filter ?? kept);
  const chooseFilter = (f: string) => {
    setChosen(true);
    keep(f);
  };
  // Where the page was scrolled to before the redraw, put back after it: the
  // section's new copy would start at the top (the page's own scroller on a
  // wide screen, the window's on a phone).
  const scroller = useRef<HTMLDivElement>(null);
  const scrolled = useRef<{ top: number; y: number } | null>(null);
  const redraw = () => {
    scrolled.current = { top: scroller.current?.scrollTop ?? 0, y: window.scrollY };
    setRev((n) => n + 1);
  };
  useLayoutEffect(() => {
    const at = scrolled.current;
    if (!at) return;
    scrolled.current = null;
    if (scroller.current) scroller.current.scrollTop = at.top;
    window.scrollTo(0, at.y);
  }, [rev]);
  const change = useMemo(() => makeChange(shell.unauthorized, shell.toast, redraw), [shell]);

  const main = useQuery({ queryKey: ['settings'], queryFn: () => ok(client.api.settings.$get()) as Promise<unknown> as Promise<Page> });
  const ready = Boolean(main.data);
  const log = useQuery({
    queryKey: ['settings', 'log'],
    enabled: ready && sec === 'registro',
    queryFn: () => ok(client.api.settings.log.$get()).then((d) => (d as { registro: LogEntry[] }).registro),
  });
  const repos = useQuery({
    queryKey: ['settings', 'repos'],
    // A repo's settings are in its workspace's page (#611), or in Repos without workspaces.
    enabled: ready && (sec === 'repos' || (sec === 'workspaces' && Boolean(view.repo))),
    queryFn: () => ok(client.api.settings.repos.$get()) as Promise<unknown> as Promise<Repos>,
  });
  const connections = useQuery({
    queryKey: ['settings', 'connections'],
    enabled: ready && sec === 'instalacion',
    queryFn: () => ok(client.api.settings.connections.$get()) as Promise<unknown> as Promise<ConnectionsData>,
  });
  // A workspace's page (#501): its integrations, and the Claude accounts.
  const inWorkspace = sec === 'workspaces' && Boolean(view.workspace);
  const accounts = useQuery({
    queryKey: ['settings', 'accounts'],
    enabled: ready && inWorkspace,
    queryFn: () => ok(client.api.settings.accounts.$get()) as Promise<unknown> as Promise<AccountsData>,
  });
  const codex = useQuery({
    queryKey: ['settings', 'codex'],
    enabled: ready && inWorkspace,
    queryFn: () => ok(client.api.settings.codex.$get()) as Promise<unknown> as Promise<CodexAccounts>,
  });
  const workspace = view.workspace || null;
  const integrations = useQuery({
    queryKey: ['settings', 'integrations', workspace ?? ''],
    enabled: ready && inWorkspace,
    queryFn: () => ok(client.api.settings.integrations.$get({ query: workspace ? { workspace } : {} })) as Promise<unknown> as Promise<IntegrationsData>,
  });
  const workspaces = useQuery({
    queryKey: ['settings', 'workspaces'],
    enabled: ready && sec === 'workspaces',
    queryFn: () => ok(client.api.settings.workspaces.$get()) as Promise<unknown> as Promise<WorkspacesData>,
  });
  // A workspace's Acceso tab (#713).
  const access = useQuery({
    queryKey: accessKey(view.workspace ?? ''),
    enabled: ready && inWorkspace && view.integration === 'acceso',
    queryFn: () => ok(client.api.settings.workspaces[':slug'].access.$get({ param: { slug: view.workspace! } })) as Promise<unknown> as Promise<Access>,
  });
  const user = useQuery({
    queryKey: ['settings', 'user', login],
    enabled: ready && sec === 'usuarios' && Boolean(login),
    queryFn: () => ok(client.api.settings.users[':login'].$get({ param: { login: login! } })) as Promise<unknown> as Promise<UserData>,
  });
  const team = useQuery({
    queryKey: ['settings', 'users'],
    enabled: ready && sec === 'usuarios' && !login && !account,
    queryFn: () => ok(client.api.settings.users.$get()) as Promise<unknown> as Promise<Team>,
  });
  // The portal's accounts (role Usuario), when the portal is set up.
  const portal = useQuery({
    queryKey: ['portal-admin'],
    enabled: ready && sec === 'usuarios' && !login && portalAdmin,
    queryFn: () => ok(client.api['portal-admin'].$get()) as Promise<unknown> as Promise<Portal>,
  });

  const queries = [main, log, repos, connections, accounts, codex, integrations, workspaces, access, user, team, portal];
  const error = queries.find((q) => q.error)?.error;
  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) shell.unauthorized(error.message);
  }, [error, shell]);

  const d = main.data;
  const data: Data = {
    view,
    log: log.data,
    repos: repos.data,
    connections: connections.data,
    accounts: accounts.data,
    codex: codex.data,
    integrations: integrations.data,
    access: access.data,
    workspaces: workspaces.data,
    team: team.data,
    user: user.data,
    portal: portal.data,
    portalError: portal.error?.message,
    filter,
    chooseFilter,
  };
  const setup = useMemo(
    () => (snap.access.admin ? setupOf(view, integrations.data, workspaces.data, snap.integrations?.first) : null),
    [snap, view, integrations.data, workspaces.data],
  );
  let body: ReactNode;
  if (!d)
    body = error && !(error instanceof ApiError && error.status === 401) ? <p className="bad">{error.message}</p> : <div className="empty">Cargando…</div>;
  else body = <Section key={rev} d={d} data={data} />;
  return (
    <ChangeContext.Provider value={change}>
      <TourProvider setup={setup} of={stepsOfPage(view)}>
        <div className="today aj" ref={scroller}>
          <div className="aj-col">{body}</div>
        </div>
      </TourProvider>
    </ChangeContext.Provider>
  );
}

function Section({ d, data }: { d: Page; data: Data }) {
  const { section, login, repo, account } = data.view;
  switch (section) {
    case 'notificaciones':
      return <Notifications d={d} />;
    case 'general':
      return <General d={d} />;
    case 'repos':
      return repo ? <Repo data={data} repo={repo} /> : <RepoList data={data} />;
    case 'workspaces':
      if (data.view.workspace && repo) return <Repo data={data} repo={repo} workspace={data.view.workspace} />;
      return data.view.workspace ? <WorkspacePage d={d} data={data} slug={data.view.workspace} page={data.view.integration} /> : <WorkspaceList data={data} />;
    case 'exploracion':
      return <Exploration d={d} />;
    case 'previews':
      return <Previews d={d} />;
    case 'instalacion':
      return <Installation data={data} />;
    case 'usuarios':
      return account ? <Account data={data} id={account} /> : login ? <User data={data} login={login} /> : <Users data={data} />;
    case 'registro':
      return <Log data={data} />;
    default:
      return <Profile d={d} />;
  }
}
