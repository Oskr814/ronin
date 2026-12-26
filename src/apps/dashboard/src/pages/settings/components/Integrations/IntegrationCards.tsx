import { useCommonWords, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Logo } from '@apps/dashboard/src/lib/logos.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { usePrograms, type Program } from '@apps/dashboard/src/lib/programs/query.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { Chip, type Tone } from './Chip.js';

type RoleKey = 'issues' | 'code' | 'agent';
interface Card {
  id: string;
  name: string;
  logo: string;
  // The integration's page; without it, it comes later.
  page?: string;
}

// The integrations each role can have, today and coming. GitHub is two:
// the code and the issues, with one page.
const catalog = (words: Words): Array<{ role: RoleKey; title: string; lead: string; cards: Card[] }> => [
  {
    role: 'code',
    title: 'Código',
    lead: `Una, obligatoria: los repositorios, las ramas y los ${words.change.many}.`,
    cards: [
      { id: 'github', name: 'GitHub', logo: 'github', page: 'github' },
      { id: 'gitlab', name: 'GitLab', logo: 'gitlab' },
    ],
  },
  {
    role: 'issues',
    title: 'Issues',
    lead: 'Una, obligatoria: de dónde salen los issues que se trabajan. Se elige a mano, también en una instalación que ya existía.',
    cards: [
      { id: 'github', name: 'GitHub Issues', logo: 'github', page: 'github' },
      { id: 'linear', name: 'Linear', logo: 'linear', page: 'linear' },
      { id: 'jira', name: 'JIRA', logo: 'jira', page: 'jira' },
    ],
  },
  {
    role: 'agent',
    title: 'Agentes',
    lead: 'Al menos uno, obligatorio: quienes corren las tareas.',
    cards: [
      { id: 'claude', name: 'Claude', logo: 'claude', page: 'claude' },
      { id: 'codex', name: 'Codex', logo: 'openai', page: 'codex' },
    ],
  },
];

// An agent's program that isn't there yet (#1381).
const PROGRAM: Record<Exclude<Program['step'], 'installed'>, [Tone, string]> = {
  missing: [null, 'Sin instalar'],
  installing: [null, 'Instalando…'],
  checking: [null, 'Instalando…'],
  failed: [false, '○ No se pudo instalar'],
};

const connected = (n: number) => `${n} conectada${n === 1 ? '' : 's'}`;

// What the tour says of a role: where it's chosen, before its cards.
function RoleTip({ role, connected }: { role: RoleKey; connected: boolean }) {
  if (role === 'code')
    return (
      <TourTip step="code" title="Empieza por el código">
        {connected
          ? 'Ya está conectado: ábrelo para agregar el primer repositorio.'
          : 'Elige dónde están tus repositorios. Ahí llegan también los cambios para revisar.'}
      </TourTip>
    );
  if (role === 'issues')
    return (
      <TourTip step="issues" title="¿Dónde están tus issues?">
        Abre la que usa tu equipo. Se puede cambiar después.
      </TourTip>
    );

  return (
    <TourTip step="agent" title="Elige un agente">
      Es quien lee el código y hace los cambios. Con uno alcanza para empezar.
    </TourTip>
  );
}

// Each role with its cards: whether it's set up, and each integration's state for it.
export function IntegrationCards({ x, data, slug }: { x: IntegrationsData; data: Data; slug: string }) {
  const shell = useShell();
  const words = useCommonWords(x.code?.repos);
  // The workspace's own agents with their token, not every account of the
  // installation: another workspace's isn't connected here.
  const own = data.workspaces?.workspaces.find((w) => w.slug === slug)?.agents ?? [];
  const mine = new Set(own.filter((a) => a.integration === 'claude').map((a) => a.account));
  // Its Codex connections: its account (#1019), and whether it still has its session, and its gateways.
  const codexOwn = own.filter((a) => a.integration === 'codex');
  const codex = codexOwn.find((a) => a.kind !== 'gateway');
  const codexGateway = codexOwn.some((a) => a.kind === 'gateway');
  const codexAccount = codex ? data.codex?.accounts?.find((a) => a.account === codex.account) : undefined;
  // A gateway (#1302) counts too: its key is checked when it's connected.
  const gateways = own.filter((a) => a.integration === 'claude' && a.kind === 'gateway').length;
  const agents = (data.accounts?.cuentas.filter((a) => a.tokenSet && mine.has(a.account)).length ?? 0) + gateways;
  const github = x.code?.github ?? null;
  const programs = usePrograms();
  const claude = programs.of('claude');
  const codexProgram = programs.of('codex');

  const role = (r: RoleKey): [Tone, string] => {
    const done = r === 'issues' ? Boolean(x.issues) : !x.missing.includes(r);
    if (!done) return [null, 'Falta conectar'];
    if (r === 'code' && !x.code?.repos.length) return [null, 'Falta un repositorio'];
    if (r === 'agent' && x.missing.includes('levels')) return [null, 'Falta elegir sus modelos'];

    return [true, '● Configurado'];
  };
  const card = (r: RoleKey, id: string): [Tone, string] => {
    if (r === 'issues' && id === 'github')
      return x.issues?.integration === 'github' ? [true, '● En uso'] : x.options.github ? [null, 'Disponible'] : [null, 'Hace falta GitHub en Código'];
    if (r === 'code' && id === 'github') {
      if (!x.code?.credential) return [null, 'Falta conectar'];
      return github?.ok ? [true, '● Conectado'] : [false, `○ ${github?.error ?? 'No responde'}`];
    }
    if (r === 'agent' && id === 'claude') {
      if (claude && claude.step !== 'installed') return PROGRAM[claude.step];
      if (agents) return [true, `● ${connected(agents)}`];
      return claude ? [null, 'Instalado, falta conectar'] : [null, 'Falta conectar'];
    }
    if (r === 'agent' && id === 'codex') {
      if (codexProgram && codexProgram.step !== 'installed') return PROGRAM[codexProgram.step];
      if (!codexOwn.length) return [null, codexProgram ? 'Instalado, falta conectar' : 'Disponible'];
      if (!codexGateway && codexAccount && (codexAccount.lostAt || !codexAccount.signedIn)) return [false, '○ Sin sesión'];
      return [true, codexOwn.some((a) => a.default) ? '● En uso' : '● Conectada'];
    }
    if (r === 'issues' && id === 'linear') {
      const scope = x.linear?.scope;
      if (x.issues?.integration === 'linear') return [true, `● En uso · ${scope?.teamKey ?? ''}`];
      if (scope) return [true, `● Conectado · ${scope.teamKey}`];
      return x.linear?.connections.some((c) => c.check?.ok) ? [null, 'Falta el equipo'] : [null, 'Disponible'];
    }
    if (r === 'issues' && id === 'jira') {
      const scope = x.jira?.scope;
      if (x.issues?.integration === 'jira') return [true, `● En uso · ${scope?.projectKey ?? ''}`];
      if (scope) return [true, `● Conectado · ${scope.projectKey}`];
      return x.jira?.connections.some((c) => c.check?.ok) ? [null, 'Falta el proyecto'] : [null, 'Disponible'];
    }
    return [null, 'Próximamente'];
  };

  return (
    <>
      {catalog(words).map((section) => {
        const [good, label] = role(section.role);
        return (
          <section key={section.role} className="aj-sec int-role" data-role={section.title}>
            <h2>
              {section.title} <Chip good={good}>{label}</Chip>
            </h2>
            <p className="aj-d">{section.lead}</p>
            <RoleTip role={section.role} connected={Boolean(x.code?.credential)} />
            <div className="int-cards">
              {section.cards.map((c) => {
                const [tone, state] = card(section.role, c.id);
                const inner = (
                  <>
                    <span className="int-logo-box">
                      <Logo name={c.logo} title={c.name} />
                    </span>
                    <span className="int-card-t">
                      <b>{c.name}</b>
                      <Chip good={tone}>{state}</Chip>
                    </span>
                  </>
                );
                return c.page ? (
                  <a
                    key={c.id}
                    className="int-card"
                    href={`/ajustes/workspaces/${slug}/${c.page}`}
                    data-intcard={`${section.role}:${c.id}`}
                    onClick={(event) => {
                      event.preventDefault();
                      shell.openSettings('workspaces', `${slug}/${c.page}`);
                    }}
                  >
                    {inner}
                  </a>
                ) : (
                  <div key={c.id} className="int-card soon" aria-disabled="true" data-intcard={`${section.role}:${c.id}`}>
                    {inner}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}
