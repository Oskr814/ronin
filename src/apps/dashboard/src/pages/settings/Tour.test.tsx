// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextStep, stepsOf } from '@apps/dashboard/src/lib/first-steps.js';
import { Today } from '@apps/dashboard/src/pages/today/Today.js';
import { changed, useShellVersion } from '@apps/dashboard/src/shell/hooks.js';
import { IntegrationsNotice } from '@apps/dashboard/src/shell/IntegrationsNotice.js';
import { queryClient, S, SNAPSHOT_KEY } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testShell, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Settings } from './Settings.js';

// Primeros pasos (#1438), from an empty installation to a workspace that
// takes work, over the real pages and an invented server that remembers
// what was connected. At each stop there's one balloon, and what it points
// at is right after it: a balloon that can't find it fails here.

type Agent = 'claude' | 'codex';
const PAGE = { me: { login: 'ana-dev', admin: true }, perfil: {}, notificaciones: [], linear: [], valores: [], fixed: {}, agente: { models: [], efforts: [] } };
const TODAY = {
  today: { runs: 0, finished: 0, ok: 0, failed: 0, usageLimit: 0, medianMs: null, p90Ms: null },
  yesterday: { runs: 0 },
  week: [],
  cycles: [],
  timeline: [],
  from: new Date().toISOString(),
};
const REPO = 'northwind/backoffice';
const MODELS: Record<Agent, string[]> = {
  claude: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'],
  codex: ['gpt-5-mini', 'gpt-5', 'gpt-5-codex'],
};

const start = () => ({
  made: false,
  worked: false,
  token: false,
  refuse: null as string | null,
  repos: [] as string[],
  tracker: { linear: { on: false, scope: false }, jira: { on: false, scope: false } },
  issues: null as string | null,
  programs: { claude: 'missing', codex: 'missing' } as Record<Agent, string>,
  agents: [] as Array<{ id: string; name: string; integration: Agent; account: string; kind: string; default: boolean }>,
  chosen: null as string[] | null,
  levels: {} as Record<string, { model: string }>,
});
let st = start();

const missing = () => [
  ...(st.token ? [] : ['code']),
  ...(st.issues ? [] : ['issues']),
  ...(st.agents.length ? (['fast', 'balanced', 'advanced'].every((l) => st.levels[l]) ? [] : ['levels']) : ['agent']),
];
const setup = () => ({ workspace: st.made ? { slug: 'northwind', name: 'Northwind' } : null, repos: st.repos, missing: missing() });
const snap = () =>
  testSnapshot({
    repos: st.repos,
    integrations: {
      ready: !missing().length,
      missing: missing(),
      workspaces: st.repos.length
        ? [{ slug: 'northwind', name: 'Northwind', repos: st.repos, ready: !missing().length, missing: missing(), worked: st.worked }]
        : [],
      list: [],
      none: !st.made,
      first: st.worked ? null : { ...setup(), others: false },
    },
  } as never);

const workspaces = (extra = {}) => ({
  db: true,
  reposDir: '/repos',
  workspaces: st.made
    ? [
        {
          slug: 'northwind',
          name: 'Northwind',
          repos: st.repos,
          agents: st.agents,
          issues: st.issues,
          code: 'GitHub',
          ready: st.repos.length ? !missing().length : null,
          missing: st.repos.length ? missing() : [],
          worked: st.worked,
        },
      ]
    : [],
  ...extra,
});
const integrations = () => {
  const { linear, jira } = st.tracker;

  return {
    db: true,
    key: true,
    personal: true,
    workspace: setup().workspace,
    ready: !missing().length,
    missing: missing(),
    worked: st.worked,
    code: { name: 'GitHub', integration: 'github', credential: st.token, github: st.token ? { ok: true, login: 'ana' } : null, repos: st.repos },
    issues: st.issues ? { name: st.issues, integration: st.issues, sameAsCode: false, repos: st.repos } : null,
    options: { github: true },
    linear: {
      connections: linear.on ? [{ id: '2', name: 'Linear', credential: true, check: { ok: true, teams: [{ id: 't1', key: 'TIE', name: 'Tienda' }] } }] : [],
      scope: linear.scope ? { connectionId: '2', teamId: 't1', teamKey: 'TIE', teamName: 'Tienda' } : null,
    },
    jira: {
      connections: jira.on
        ? [{ id: '3', name: 'JIRA', site: 'northwind.atlassian.net', credential: true, check: { ok: true, projects: [{ key: 'TIE', name: 'Tienda' }] } }]
        : [],
      scope: jira.scope ? { connectionId: '3', projectKey: 'TIE', projectName: 'Tienda' } : null,
    },
    mail: { user: '', password: false },
  };
};
const programs = () => ({
  programs: (['claude', 'codex'] as const).map((kind) => ({
    kind,
    name: kind === 'claude' ? 'Claude Code' : 'Codex',
    step: st.programs[kind],
    version: '1.0.0',
    bytes: 1e8,
  })),
});
const lists = () => ({
  lists: st.agents.map((a) => ({
    integration: a.integration,
    account: a.account,
    chosen: st.chosen,
    fresh: [],
    models: MODELS[a.integration].map((value) => ({ value, name: value, efforts: [] })),
  })),
});
const connect = (integration: Agent, kind: string) => {
  st.agents = [{ id: '9', name: integration, integration, account: 'northwind', kind, default: true }];
  // A subscription of Claude comes with its levels.
  if (integration === 'claude' && kind !== 'gateway') st.levels = { fast: { model: 'haiku' }, balanced: { model: 'sonnet' }, advanced: { model: 'opus' } };
};

// What each POST changes, and what it answers.
const POST: Record<string, (body: Record<string, never>) => unknown> = {
  '/api/settings/workspaces': () => ((st.made = true), workspaces()),
  '/api/settings/integrations/code/token': () => ((st.token = true), integrations()),
  '/api/settings/workspaces/northwind/repos/add': (body) => (
    (st.repos = [body.repo]),
    workspaces({ added: { repo: body.repo, back: false, path: '/repos/x', branch: body.branch ?? 'develop', main: 'develop' } })
  ),
  '/api/settings/integrations/issues/github': () => ((st.issues = 'github'), integrations()),
  '/api/settings/integrations/linear/key': () => ((st.tracker.linear.on = true), integrations()),
  '/api/settings/integrations/linear/team': () => ((st.tracker.linear.scope = true), integrations()),
  '/api/settings/integrations/issues/linear': () => ((st.issues = 'linear'), integrations()),
  '/api/settings/integrations/jira/key': () => ((st.tracker.jira.on = true), integrations()),
  '/api/settings/integrations/jira/project': () => ((st.tracker.jira.scope = true), integrations()),
  '/api/settings/integrations/issues/jira': () => ((st.issues = 'jira'), integrations()),
  '/api/programs/claude/install': () => ((st.programs.claude = 'installed'), programs()),
  '/api/programs/codex/install': () => ((st.programs.codex = 'installed'), programs()),
  '/api/settings/workspaces/northwind/claude': () => (connect('claude', 'subscription'), workspaces()),
  '/api/settings/workspaces/northwind/codex/login': () => (connect('codex', 'subscription'), { step: 'done', account: 'northwind' }),
  '/api/settings/workspaces/northwind/gateways': (body) => (connect(body.agent ?? 'claude', 'gateway'), workspaces({ connected: '9' })),
  '/api/settings/workspaces/northwind/gateways/9/models': (body) => ((st.chosen = body.models), lists()),
};
const GET: Record<string, () => unknown> = {
  '/api/today': () => TODAY,
  '/api/programs': programs,
  '/api/settings': () => PAGE,
  '/api/settings/accounts': () => ({
    plans: [],
    cuentas: st.agents.map((a) => ({
      account: a.account,
      repos: [],
      plan: { id: 'pro', name: 'Pro', priceUsd: null },
      usage: null,
      quota: null,
      tokenSet: a.integration === 'claude' && a.kind !== 'gateway',
    })),
  }),
  '/api/settings/codex': () => ({
    accounts: st.agents
      .filter((a) => a.integration === 'codex' && a.kind !== 'gateway')
      .map((a) => ({
        connection: '9',
        account: a.account,
        workspaces: ['northwind'],
        signedIn: true,
        email: null,
        plan: null,
        quota: null,
        lostAt: null,
        login: null,
      })),
  }),
  '/api/settings/integrations': integrations,
  '/api/settings/models': lists,
  '/api/settings/workspaces': () => workspaces(),
  '/api/settings/workspaces/northwind/models': () => ({
    slug: 'northwind',
    name: 'Northwind',
    level: 'balanced',
    agents: st.agents.map((a) => ({ ...a, levels: st.levels, missing: [] })),
    exceptions: [],
    tasks: [],
  }),
  '/api/settings/workspaces/northwind/repos/reachable': () => ({ repos: [{ repo: REPO, main: 'develop' }] }),
  '/api/settings/workspaces/northwind/skills': () => ({ all: { skill: '*', versions: [] }, flows: [] }),
  '/api/settings/workspaces/northwind/repos/branches': () => ({ branches: {} }),
  '/api/settings/workspaces/northwind/gateways/9': () => ({
    id: '9',
    baseUrl: 'https://gateway.example.com',
    models: 3,
    budget: null,
    state: 'ok',
    resetAt: null,
    error: null,
  }),
};

// The shell around the pages: Hoy, or the address of Ajustes it was asked for.
let settings = false;
const newIssue = vi.fn();
const shell = testShell({
  newIssue,
  openToday: () => {
    queryClient.setQueryData(SNAPSHOT_KEY, snap());
    settings = false;
    changed();
  },
  openSettings: (section, path) => {
    const [workspace, integration] = section === 'workspaces' && path ? path.split('/') : [];
    Object.assign(S.aj, { sec: section, login: null, repo: null, cuenta: null, f: null, workspace: workspace ?? null, integration: integration ?? null });
    settings = true;
    changed();
  },
});
function Dashboard() {
  useShellVersion();

  return (
    <>
      <IntegrationsNotice />
      {settings ? <Settings key={JSON.stringify(S.aj)} /> : <Today />}
    </>
  );
}

beforeEach(() => {
  st = start();
  settings = false;
  sessionStorage.clear();
  localStorage.clear();
  newIssue.mockClear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
      if (init?.method !== 'POST') return json(GET[path]?.() ?? {});
      if (st.refuse) {
        const error = st.refuse;
        st.refuse = null;

        return json({ error }, 422);
      }
      if (path.endsWith('/levels')) {
        st.levels = { ...st.levels, [body.level]: { model: body.model } };

        return json({});
      }

      return json(POST[path]!(body as never));
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const click = (selector: string) => act(async () => void fireEvent.click($(selector)));
const text = (words: string) => act(async () => void fireEvent.click(screen.getByText(words)));
const type = (label: string, value: string) => act(async () => void fireEvent.change(screen.getByLabelText(label), { target: { value } }));
const submit = (label: string) => act(async () => void fireEvent.submit(screen.getByLabelText(label).closest('form')!));

// The balloon with that title, alone, with what it points at beside it, and no bar.
async function stop(title: string, points: string) {
  await waitFor(() => expect($('.tour > b')?.textContent).toBe(title));
  const tips = document.querySelectorAll<HTMLElement>('.tour');
  expect(tips).toHaveLength(1);
  const target = tips[0]!.classList.contains('under') ? tips[0]!.previousElementSibling : tips[0]!.nextElementSibling;
  await waitFor(() => expect(target?.matches(points) || target?.querySelector(points), `«${title}» no señala ${points}`).toBeTruthy());
  expect($('[data-guide]')).toBeNull();
}

async function toCode() {
  await text('Empezar');
  await stop('Crea el workspace', '[data-ajwscreate]');
  expect($('.tour .next').textContent).toBe('Después: Conectar el código');
  await type('Nombre del workspace', 'Northwind');
  await click('[data-ajwscreate]');
  await stop('Empieza por el código', '[data-intcard="code:github"]');
  await click('[data-intcard="code:github"]');
  await stop('Conecta GitHub con un token', '[data-intcodetoken]');
}
async function toIssues() {
  await toCode();
  await type('Token de GitHub', 'ghp_ejemplo');
  await submit('Token de GitHub');
  await stop('Agrega el primer repositorio', '#ajws-new-repo');
  expect($('.tour .next').textContent).toBe('Después: Elegir los issues');
  await waitFor(() => expect($('#ajws-reachable option')).toBeTruthy());
  await type('Repositorio nuevo', REPO);
  expect($<HTMLInputElement>('#ajws-new-branch').value).toBe('develop');
  await click('[data-ajwsnew]');
  await stop('¿Tus issues están en GitHub?', '[data-intgithubissues]');
}
async function byGithub() {
  await click('[data-intgithubissues]');
  await stop('Los issues están listos', '.aj-crumbs');
}
async function byLinear() {
  await click('[data-touract]');
  await stop('¿Dónde están tus issues?', '[data-intcard="issues:linear"]');
  await click('[data-intcard="issues:linear"]');
  await stop('Conecta Linear', '[data-intlinearkey]');
  await type('API key de Linear', 'lin_api_ejemplo');
  await submit('API key de Linear');
  await stop('Elige el equipo', '[data-intlinearteam]');
  await type('Equipo de Linear', 't1');
  await stop('Usa Linear', '[data-intlinearissues]');
  await click('[data-intlinearissues]');
  await stop('Los issues están listos', '.aj-crumbs');
}
async function byJira() {
  await click('[data-touract]');
  await stop('¿Dónde están tus issues?', '[data-intcard="issues:jira"]');
  await click('[data-intcard="issues:jira"]');
  await stop('Conecta JIRA', '[data-intjiraconnect]');
  await type('Sitio de JIRA', 'https://northwind.atlassian.net');
  await type('Correo de la cuenta de Atlassian', 'persona@gmail.com');
  await type('API token de JIRA', 'ejemplo');
  await click('[data-intjiraconnect]');
  await stop('Elige el proyecto', '[data-intjiraproject]');
  await type('Proyecto de JIRA', 'Tienda (TIE)');
  await stop('Usa JIRA', '[data-intjiraissues]');
  await click('[data-intjiraissues]');
  await stop('Los issues están listos', '.aj-crumbs');
}
async function toAgent(agent: Agent) {
  await click('[data-touract]');
  await stop('Elige un agente', `[data-intcard="agent:${agent}"]`);
  await click(`[data-intcard="agent:${agent}"]`);
  await stop(`Instala ${agent === 'claude' ? 'Claude Code' : 'Codex'}`, '.btn-s.primary');
  await text('Instalar');
}
async function byAccount(agent: Agent) {
  await toAgent(agent);
  if (agent === 'claude') {
    await stop('Conecta Claude', '[data-intclaudetoken]');
    await type('Token de Claude', 'sk-ant-oat-ejemplo');
    await submit('Token de Claude');
    return;
  }
  await stop('Conecta Codex', '[data-intcodexlogin]');
  await click('[data-intcodexlogin]');
  await stop('Revisa los niveles', '[data-ajpropose]');
  await click('[data-ajpropose]');
}
async function byGateway(agent: Agent) {
  await toAgent(agent);
  await stop(agent === 'claude' ? 'Conecta Claude' : 'Conecta Codex', agent === 'claude' ? '[data-connhow="gateway"]' : '[data-intcodexlogin]');
  await click(agent === 'claude' ? '[data-connhow="gateway"]' : '[data-codexgwadd]');
  const fields = [...document.querySelectorAll<HTMLInputElement>('[data-gwform] input')];
  await act(async () => ['Gateway', 'https://gateway.example.com', 'sk-ejemplo'].forEach((value, i) => fireEvent.change(fields[i]!, { target: { value } })));
  await click('[data-gwsubmit]');
  await stop('Elige los modelos', '[data-gwall]');
  await click('[data-gwall]');
  await stop('Revisa los niveles', '[data-gwlevelsdone]');
  await click('[data-ajpropose]');
}

describe('primeros pasos (#1438)', () => {
  it.each([
    ['GitHub Issues', 'Claude con su cuenta', byGithub, () => byAccount('claude')],
    ['Linear', 'Claude con un gateway', byLinear, () => byGateway('claude')],
    ['JIRA', 'Codex con su cuenta', byJira, () => byAccount('codex')],
    ['GitHub Issues', 'Codex con un gateway', byGithub, () => byGateway('codex')],
  ])('takes a new installation to work with %s and %s: each balloon finds what it points at', async (_tracker, _agent, issues, agent) => {
    showPage(<Dashboard />, { snap: snap(), shell });
    expect($('[data-firststeps]').textContent).toContain('Conecta tu primer workspace');

    await toIssues();
    await issues();
    await agent();
    await stop('Northwind ya toma trabajo', '.aj-crumbs');
    await click('[data-touract]');

    expect(nextStep(stepsOf(setup()))).toBeUndefined();
    expect($('[data-firststeps] h2').textContent).toBe('Northwind ya toma trabajo');
    await text('Nuevo issue');
    expect(newIssue).toHaveBeenCalledWith(REPO);
    await text('Entendido');
    expect($('[data-firststeps]')).toBeNull();
  });

  it('goes back to Hoy with Seguir después or Esc, and goes on from there', async () => {
    showPage(<Dashboard />, { snap: snap(), shell });
    await toCode();

    await text('Seguir después');
    const left = $('[data-firststeps]').textContent;
    const notice = screen.queryByText(/No se toma trabajo/);
    await text('Continuar');
    await stop('Empieza por el código', '.int-cards');
    await act(async () => void fireEvent.keyDown(document.body, { key: 'Escape' }));

    expect(left).toContain('Sigue: Conectar el código');
    expect(left).toContain('1 de 4 pasos listos.');
    expect(notice).toBeNull();
    expect($('[data-firststeps]')).toBeTruthy();
  });

  it('without the tour, a bar says what is missing and takes it up again; also where no balloon has a place', async () => {
    st.made = true;
    showPage(<Dashboard />, { snap: snap(), shell });
    await act(async () => shell.openSettings('workspaces', 'northwind/linear'));
    await waitFor(() => expect($('[data-guide]').textContent).toContain('Primeros pasos · 3 de 4'));
    expect($('.tour')).toBeNull();

    await text('Seguir con el tour');
    await stop('Conecta Linear', '[data-intlinearkey]');
    await act(async () => shell.openSettings('workspaces', 'northwind/skills'));
    await waitFor(() => expect($('[data-guide]').textContent).toContain('Primeros pasos · 2 de 4'));
    await click('[data-guide] button');

    await stop('Empieza por el código', '.int-cards');
  });

  it('says next to the token why GitHub refused it, and stays on it', async () => {
    showPage(<Dashboard />, { snap: snap(), shell });
    await toCode();
    st.refuse = 'al token le falta el scope';

    await type('Token de GitHub', 'ghp_corto');
    await submit('Token de GitHub');

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('No se guardó: al token le falta el scope'));
    expect($<HTMLInputElement>('[data-intcodetoken]').disabled).toBe(false);
    await stop('Conecta GitHub con un token', '[data-intcodetoken]');
  });

  it('has nothing of a workspace that already worked, in Hoy nor in its pages', async () => {
    Object.assign(st, { made: true, worked: true, repos: [REPO] });
    showPage(<Dashboard />, { snap: snap(), shell });
    const today = $('[data-firststeps]');

    await act(async () => shell.openSettings('workspaces', 'northwind'));
    await waitFor(() => expect($('.int-missing').textContent).toContain('No se toma trabajo.'));

    expect(today).toBeNull();
    expect($('[data-guide]')).toBeNull();
  });
});
