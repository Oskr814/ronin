import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useSettingsView, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import { Logo } from '@apps/dashboard/src/lib/logos.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { AccountCards, plansLead } from './Accounts.js';
import { AgentModels } from './Values.js';
import { onCommit, Row, SectionLink, Source, useChange } from './parts.js';
import type { Integrations as IntegrationsData, Page } from './model.js';
import type { Data } from './Settings.js';

// Ajustes → Integraciones (#501): what ronin works with, by role. Issues and
// code, one each, and at least one agent are required: until the three are
// there ronin takes no work, and this page and the notice above every page
// say what's missing. Each role shows the integrations it can have as
// cards; a card opens that integration's page, where it's set up. The
// credentials are sealed in the database with RONIN_CONNECTIONS_KEY and
// never come back here: only whether there's one and whether it answers.

// The query of one workspace's (#501, workspaces): null is the default.
const keyOf = (workspace: string | null) => ['settings', 'integrations', workspace ?? 'default'];
const queryOf = (workspace: string | null) => ({ query: workspace ? { workspace } : {} });

// Whose integrations these are, when the installation has more than one
// workspace: each chooses its own. Moving to another keeps the page.
function WorkspacePicker({ x }: { x: IntegrationsData }) {
  const shell = useShell();
  const view = useSettingsView();
  const all = x.workspaces ?? [];
  if (all.length < 2) return null;
  const current = x.workspace?.slug ?? 'default';
  return (
    <div className="int-ws">
      <span className="m">Workspace</span>
      <div className="aj-seg">
        {all.map((w) => (
          <button
            key={w.slug}
            data-intws={w.slug}
            aria-pressed={w.slug === current}
            onClick={() => shell.openSettings('integraciones', view.integration, null, null, w.slug === 'default' ? null : w.slug)}
          >
            {w.name}
          </button>
        ))}
      </div>
    </div>
  );
}

type RoleKey = 'issues' | 'code' | 'agent' | 'mail';
// A good state, a bad one, or neither (one that isn't needed).
type Tone = boolean | null;
interface Card {
  id: string;
  name: string;
  logo: string;
  // The integration's page; without it, it comes later.
  page?: string;
}

// The integrations each role can have, today and coming. GitHub is two:
// the code and the issues, with one page.
const CATALOG: Array<{ role: RoleKey; title: string; lead: string; cards: Card[] }> = [
  {
    role: 'issues',
    title: 'Issues',
    lead: 'Una, obligatoria: de dónde salen los issues que ronin trabaja. Se elige a mano, también en una instalación que ya existía.',
    cards: [
      { id: 'github', name: 'GitHub Issues', logo: 'github', page: 'github' },
      { id: 'linear', name: 'Linear', logo: 'linear' },
      { id: 'jira', name: 'JIRA', logo: 'jira' },
    ],
  },
  {
    role: 'code',
    title: 'Código',
    lead: 'Una, obligatoria: los repos, las ramas y los PRs.',
    cards: [
      { id: 'github', name: 'GitHub', logo: 'github', page: 'github' },
      { id: 'gitlab', name: 'GitLab', logo: 'gitlab' },
    ],
  },
  {
    role: 'agent',
    title: 'Agentes',
    lead: 'Al menos uno, obligatorio: quienes corren las tareas.',
    cards: [
      { id: 'claude', name: 'Claude', logo: 'claude', page: 'claude' },
      { id: 'codex', name: 'Codex', logo: 'openai' },
    ],
  },
  {
    role: 'mail',
    title: 'Avisos',
    lead: 'Opcional: los correos de ronin al equipo y al portal.',
    cards: [{ id: 'gmail', name: 'Gmail', logo: 'gmail', page: 'gmail' }],
  },
];

const PAGES: Record<string, { name: string; logo: string }> = {
  github: { name: 'GitHub', logo: 'github' },
  claude: { name: 'Claude', logo: 'claude' },
  gmail: { name: 'Gmail', logo: 'gmail' },
};

// A role's state, next to its name, and an integration's, on its card.
function Chip({ good, children }: { good: Tone; children: ReactNode }) {
  return <span className={good === null ? 'int-chip' : good ? 'int-chip ok' : 'int-chip bad'}>{children}</span>;
}

const connected = (n: number) => `${n} conectada${n === 1 ? '' : 's'}`;

// What ronin needs, and the key: on every page of Integraciones.
function Missing({ x }: { x: IntegrationsData }) {
  return (
    <>
      {x.ready ? null : (
        <div className="int-missing" role="status">
          <b>ronin no toma trabajo.</b> Falta {missingText(x.missing)}.
        </div>
      )}
      {x.key ? null : (
        <div className="int-missing" role="status">
          Sin <code>RONIN_CONNECTIONS_KEY</code> en <code>.env</code> no se puede guardar ni abrir ninguna credencial. La genera{' '}
          <code>scripts/docker.sh init</code> (o <code>scripts/local.sh</code> en modo personal); después hay que reiniciar ronin.
        </div>
      )}
    </>
  );
}

export function Integrations({ d, data }: { d: Page; data: Data }) {
  const x = data.integrations;
  const page = data.view.integration;
  const title = page ? (PAGES[page]?.name ?? page) : null;
  const head = page ? (
    <>
      <div className="aj-crumbs">
        <SectionLink to="integraciones">Integraciones</SectionLink> › <span>{title}</span>
      </div>
      <h1 className="int-title">
        {PAGES[page] ? <Logo name={PAGES[page].logo} title={title!} /> : null}
        {title}
      </h1>
    </>
  ) : (
    <h1>Integraciones</h1>
  );
  if (!x)
    return (
      <>
        {head}
        <div className="empty">Leyendo…</div>
      </>
    );
  if (!x.db)
    return (
      <>
        {head}
        <p className="lead">
          Las integraciones viven en la base de datos: sin <code>DATABASE_URL</code>, ronin trabaja con lo de <code>.env</code>, como antes.
        </p>
      </>
    );

  let body: ReactNode;
  if (!page) body = <Overview x={x} data={data} />;
  else if (page === 'github') body = <Github x={x} />;
  else if (page === 'claude') body = <Claude d={d} data={data} />;
  else if (page === 'gmail') body = <Gmail x={x} />;
  else body = <p className="bad">Esa integración no está en ronin.</p>;
  return (
    <>
      {head}
      <WorkspacePicker x={x} />
      {body}
    </>
  );
}

// Each role with its cards: whether it's set up, and each integration's state for it.
function Overview({ x, data }: { x: IntegrationsData; data: Data }) {
  const shell = useShell();
  const agents = data.accounts?.cuentas.filter((a) => a.tokenSet).length ?? 0;
  const github = x.code?.github ?? null;

  const role = (r: RoleKey): [Tone, string] => {
    if (r === 'mail') return x.mail.user && x.mail.password ? [true, '● Configurado'] : [null, 'Opcional'];
    const done = r === 'issues' ? Boolean(x.issues) : !x.missing.includes(r);
    return done ? [true, '● Configurado'] : [false, '○ Pendiente'];
  };
  const card = (r: RoleKey, id: string): [Tone, string] => {
    if (r === 'issues' && id === 'github')
      return x.issues?.integration === 'github' ? [true, '● En uso'] : x.options.github ? [null, 'Disponible'] : [null, 'Hace falta GitHub en Código'];
    if (r === 'code' && id === 'github') {
      if (!x.code?.credential) return [false, '○ Falta el token'];
      return github?.ok ? [true, '● Conectado'] : [false, `○ ${github?.error ?? 'No responde'}`];
    }
    if (r === 'agent' && id === 'claude') return agents ? [true, `● ${connected(agents)}`] : [false, '○ Falta el token'];
    if (r === 'mail' && id === 'gmail') {
      if (!x.mail.user) return [null, 'Sin configurar'];
      return x.mail.password ? [true, '● Configurado'] : [false, '○ Falta la contraseña'];
    }
    return [null, 'Próximamente'];
  };

  return (
    <>
      <p className="lead">
        Con qué trabaja ronin{(x.workspaces?.length ?? 0) > 1 && x.workspace ? ` en ${x.workspace.name}` : ''}, por rol. Issues, código y al menos un agente son
        obligatorios: hasta tener los tres, ronin no toma trabajo. Cada integración se configura en su página.
      </p>
      <Missing x={x} />
      {CATALOG.map((section) => {
        const [good, label] = role(section.role);
        return (
          <section key={section.role} className="aj-sec int-role" data-role={section.title}>
            <h2>
              {section.title} <Chip good={good}>{label}</Chip>
            </h2>
            <p className="aj-d">{section.lead}</p>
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
                    href={`/ajustes/integraciones/${c.page}`}
                    data-intcard={`${section.role}:${c.id}`}
                    onClick={(event) => {
                      event.preventDefault();
                      shell.openSettings('integraciones', c.page);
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

function Github({ x }: { x: IntegrationsData }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const [busy, setBusy] = useState(false);
  const workspace = useSettingsView().workspace;
  const KEY = keyOf(workspace);
  const put = (next: IntegrationsData) => queryClient.setQueryData(KEY, next);

  const chooseGithub = () =>
    change(async () => {
      const next = (await ok(client.api.settings.integrations.issues.github.$post(queryOf(workspace)))) as unknown as IntegrationsData;
      put(next);
      shell.toast(
        next.ready
          ? 'Listo: los issues son los de GitHub Issues. ronin toma trabajo desde el próximo tick.'
          : `Listo: los issues son los de GitHub Issues. Falta todavía ${missingText(next.missing)}.`,
      );
    });
  const stopIssues = () =>
    change(async () => {
      if (!confirm('¿Dejar de usar GitHub Issues? ronin no toma trabajo hasta que se elija otra integración de issues.')) return;
      put((await ok(client.api.settings.integrations.issues.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: sin integración de issues, ronin no toma trabajo.');
    });
  const setToken = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      const next = (await ok(client.api.settings.integrations.code.token.$post({ ...queryOf(workspace), json: { token } }))) as unknown as IntegrationsData;
      el.value = '';
      put(next);
      shell.toast(`Guardado: el código va con el token de ${next.code?.github?.login ?? 'GitHub'} desde ahora.`);
    });
  const test = async () => {
    setBusy(true);
    await queryClient.invalidateQueries({ queryKey: KEY });
    setBusy(false);
    shell.toast('Probado: lo de abajo es lo que respondió recién.');
  };

  const code = x.code?.integration === 'github' ? x.code : null;
  const github = code?.github ?? null;
  const days = github?.expires ? Math.round((Date.parse(github.expires) - Date.now()) / 86_400_000) : null;
  const answers = github ? (
    github.ok ? (
      <span className="ok-t">● Responde{days !== null ? ` · vence en ${days} días` : ''}</span>
    ) : (
      <span className="bad">○ {github.error ?? 'No responde'}</span>
    )
  ) : (
    <span className="bad">○ Sin credencial</span>
  );
  const repos = code?.repos.length ? code.repos.join(', ') : 'Ninguno todavía: se suman en repos.json.';

  return (
    <>
      <p className="lead">Los repos, las ramas y los PRs, y si se elige, también los issues: con la misma conexión, sin otra credencial.</p>
      <Missing x={x} />

      <section className="aj-sec int-role" data-role="Código">
        <h2>
          Código{' '}
          {code?.credential && github?.ok ? <Chip good>● Conectado</Chip> : <Chip good={false}>{code?.credential ? '○ No responde' : '○ Falta el token'}</Chip>}
        </h2>
        <div className="aj-card">
          <Row
            label="Cuenta"
            desc={github?.login ? `La cuenta ${github.login}.` : 'Una cuenta de GitHub con acceso a los repos.'}
            ctl={answers}
            src={
              <button data-inttest disabled={busy} onClick={test}>
                {busy ? 'Probando…' : 'Probar ahora'}
              </button>
            }
          />
          {github?.rate ? (
            <Row
              label="Cuota de la API"
              desc={`Se renueva ${when(github.rate.resetAt)}.`}
              ctl={
                <span className={github.rate.remaining < github.rate.limit / 10 ? 'bad' : 'aj-ro'}>
                  {github.rate.remaining.toLocaleString('es')} de {github.rate.limit.toLocaleString('es')}
                </span>
              }
            />
          ) : null}
          <Row label="Repos" desc="Cada uno es un proyecto del workspace." ctl={<span className="aj-ro">{repos}</span>} />
          {x.personal ? (
            <Row
              label="Token"
              desc={
                <>
                  En modo personal es el de <code>gh auth token</code>: <code>scripts/local.sh</code> lo vuelve a guardar en cada arranque. Para cambiarlo,{' '}
                  <code>gh auth login</code> y otra vez <code>scripts/local.sh</code>.
                </>
              }
              ctl={<span className="aj-ro">{code?.credential ? 'El de gh' : 'Sin token'}</span>}
            />
          ) : (
            <Row
              label={code?.credential ? 'Reconectar con otro token' : 'Conectar'}
              desc="Un PAT fine-grained de la cuenta de ronin. Se prueba contra GitHub antes de guardarlo, y vale desde ahora, sin reiniciar."
              ctl={
                <input
                  className="aj-in mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  data-intcodetoken
                  placeholder={code?.credential ? 'Pegar otro token' : 'github_pat_…'}
                  aria-label="Token de GitHub"
                  disabled={!x.key}
                  ref={onCommit(setToken)}
                />
              }
            />
          )}
        </div>
      </section>

      <section className="aj-sec int-role" data-role="Issues">
        <h2>Issues {x.issues?.integration === 'github' ? <Chip good>● En uso</Chip> : <Chip good={null}>Sin usar</Chip>}</h2>
        <div className="aj-card">
          {x.issues?.integration === 'github' ? (
            <>
              <Row label="GitHub Issues" desc="Los issues de los repos del código, con la misma conexión." ctl={answers} />
              <Row label="Alcance" desc="Los repos del workspace." ctl={<span className="aj-ro">{repos}</span>} />
              <Row
                label="Dejar de usar"
                desc="Sin integración de issues, ronin no toma trabajo hasta que se elija otra."
                ctl={
                  <button className="btn-s danger" data-intissuesremove onClick={stopIssues}>
                    Dejar de usar
                  </button>
                }
              />
            </>
          ) : (
            <Row
              label="GitHub Issues"
              desc={
                x.issues
                  ? `Los issues vienen de ${x.issues.name}: para usar los de GitHub, primero dejá de usar esa.`
                  : x.options.github
                    ? 'Los issues de los repos del código, con la misma conexión de GitHub. ronin no la elige solo.'
                    : 'Hace falta que el código sea de GitHub, con su credencial.'
              }
              ctl={
                <button className="btn-s primary" data-intgithubissues disabled={!x.options.github || Boolean(x.issues)} onClick={chooseGithub}>
                  Usar GitHub Issues
                </button>
              }
            />
          )}
        </div>
      </section>
    </>
  );
}

function Claude({ d, data }: { d: Page; data: Data }) {
  return (
    <>
      <p className="lead">
        Quienes corren las tareas. Cada cuenta de Claude, una por <code>claudeConfigDir</code> de <code>repos.json</code>, necesita su token.
        {plansLead(data.accounts)}
        {(data.integrations?.workspaces?.length ?? 0) > 1 ? ' Qué cuentas usa cada workspace se elige en Workspaces.' : ''}
      </p>
      {data.integrations ? <Missing x={data.integrations} /> : null}
      <AccountCards d={data.accounts} />
      <AgentModels d={d} />
    </>
  );
}

function Gmail({ x }: { x: IntegrationsData }) {
  const shell = useShell();
  const change = useChange();
  const [busy, setBusy] = useState(false);
  const testMail = async () => {
    setBusy(true);
    await change(
      async () => {
        const { to } = (await ok(client.api.settings.connections.mail.$post())) as { to: string };
        shell.toast(`Listo: mira tu correo (${to}).`);
      },
      (message) => message,
    );
    setBusy(false);
  };

  return (
    <>
      <p className="lead">Opcional: el remitente de todos los correos de ronin, al equipo y al portal. Sin él, los bloqueos se ven solo en el tablero.</p>
      <div className="aj-card">
        <Row
          label="Remitente"
          desc="La cuenta de Gmail con la que ronin manda los correos."
          ctl={<span className="aj-ro">{x.mail.user || 'Sin configurar'}</span>}
          src={
            <>
              {x.mail.user && !x.mail.password ? <span className="bad">○ Falta la contraseña de aplicación</span> : null}
              <Source name="GMAIL_USER / GMAIL_APP_PASSWORD" />
            </>
          }
        />
        {x.mail.user ? (
          <Row
            label="Probar"
            desc="Te manda un correo de prueba a ti, al de tu Perfil."
            ctl={
              <button className="btn-s" data-ajtestmail disabled={busy} onClick={testMail}>
                {busy ? 'Mandando…' : 'Mandar prueba'}
              </button>
            }
          />
        ) : null}
      </div>
    </>
  );
}
