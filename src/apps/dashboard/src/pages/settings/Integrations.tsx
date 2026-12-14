import { Claude } from './components/Integrations/Claude.js';
import { Codex } from './components/Integrations/Codex.js';
import { Github } from './components/Integrations/Github.js';
import { Jira } from './components/Integrations/Jira.js';
import { Linear } from './components/Integrations/Linear.js';
import type { Page } from './model.js';
import type { Data } from './Settings.js';

export { IntegrationCards } from './components/Integrations/IntegrationCards.js';
export { Missing } from './components/Integrations/Missing.js';

// A workspace's integrations (#501), on its page in Ajustes → Workspaces:
// what ronin works with there, by role. Issues and code, one each, and at
// least one agent are required: until the three are there ronin takes no
// work in its repos, and its page and the notice above every page say
// what's missing. Each role shows the integrations it can have as cards; a
// card opens that integration's page in the workspace, where it's set up.
// The credentials are the installation's connections, sealed in the
// database with RONIN_CONNECTIONS_KEY, and never come back here: only
// whether there's one and whether it answers.

// The pages of a workspace's integrations: /ajustes/workspaces/<slug>/<page>.
export const PAGES: Record<string, { name: string; logo: string }> = {
  github: { name: 'GitHub', logo: 'github' },
  claude: { name: 'Claude', logo: 'claude' },
  codex: { name: 'Codex', logo: 'openai' },
  linear: { name: 'Linear', logo: 'linear' },
  jira: { name: 'JIRA', logo: 'jira' },
};

// One integration's page in a workspace (WorkspacePage draws its title).
export function IntegrationPage({ d, data, slug, page }: { d: Page; data: Data; slug: string; page: string }) {
  const x = data.integrations;
  if (!x) return <div className="empty">Leyendo…</div>;
  if (!x.db)
    return (
      <p className="lead">
        Las integraciones viven en la base de datos: sin <code>DATABASE_URL</code>, ronin trabaja con lo de <code>.env</code>, como antes.
      </p>
    );
  if (page === 'github') return <Github x={x} data={data} slug={slug} />;
  if (page === 'claude') return <Claude d={d} data={data} slug={slug} />;
  if (page === 'codex') return <Codex d={d} data={data} slug={slug} />;
  if (page === 'linear') return <Linear x={x} />;
  if (page === 'jira') return <Jira x={x} />;
  return <p className="bad">Esa integración no está en ronin.</p>;
}
