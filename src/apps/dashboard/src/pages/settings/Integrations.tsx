import { TIER_HELP, TIER_NAME } from './tiers.js';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSettingsView, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import { Logo } from '@apps/dashboard/src/lib/logos.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { AccountCards, plansLead } from './Accounts.js';
import { AgentModels } from './Values.js';
import { onCommit, Row, Sec, Switch, useChange } from './parts.js';
import { WorkspaceRepos } from './WorkspaceRepos.js';
import type { Integrations as IntegrationsData, Page } from './model.js';
import type { Data } from './Settings.js';

// A workspace's integrations (#501), on its page in Ajustes → Workspaces:
// what ronin works with there, by role. Issues and code, one each, and at
// least one agent are required: until the three are there ronin takes no
// work in its repos, and its page and the notice above every page say
// what's missing. Each role shows the integrations it can have as cards; a
// card opens that integration's page in the workspace, where it's set up.
// The credentials are the installation's connections, sealed in the
// database with RONIN_CONNECTIONS_KEY, and never come back here: only
// whether there's one and whether it answers.

// The query of one workspace's (#501, workspaces): null is the default.
const keyOf = (workspace: string | null) => ['settings', 'integrations', workspace ?? 'default'];
const queryOf = (workspace: string | null) => ({ query: workspace ? { workspace } : {} });

type RoleKey = 'issues' | 'code' | 'agent';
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
const catalog = (words: Words): Array<{ role: RoleKey; title: string; lead: string; cards: Card[] }> => [
  {
    role: 'issues',
    title: 'Issues',
    lead: 'Una, obligatoria: de dónde salen los issues que ronin trabaja. Se elige a mano, también en una instalación que ya existía.',
    cards: [
      { id: 'github', name: 'GitHub Issues', logo: 'github', page: 'github' },
      { id: 'linear', name: 'Linear', logo: 'linear', page: 'linear' },
      { id: 'jira', name: 'JIRA', logo: 'jira' },
    ],
  },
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
    role: 'agent',
    title: 'Agentes',
    lead: 'Al menos uno, obligatorio: quienes corren las tareas.',
    cards: [
      { id: 'claude', name: 'Claude', logo: 'claude', page: 'claude' },
      { id: 'codex', name: 'Codex', logo: 'openai' },
    ],
  },
];

// The pages of a workspace's integrations: /ajustes/workspaces/<slug>/<page>.
export const PAGES: Record<string, { name: string; logo: string }> = {
  github: { name: 'GitHub', logo: 'github' },
  claude: { name: 'Claude', logo: 'claude' },
  linear: { name: 'Linear', logo: 'linear' },
};

// A role's state, next to its name, and an integration's, on its card.
function Chip({ good, children }: { good: Tone; children: ReactNode }) {
  return <span className={good === null ? 'int-chip' : good ? 'int-chip ok' : 'int-chip bad'}>{children}</span>;
}

const connected = (n: number) => `${n} conectada${n === 1 ? '' : 's'}`;

// What ronin needs, and the key: on the workspace's pages.
export function Missing({ x }: { x: IntegrationsData }) {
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
  if (page === 'linear') return <Linear x={x} />;
  return <p className="bad">Esa integración no está en ronin.</p>;
}

// Each role with its cards: whether it's set up, and each integration's state for it.
export function IntegrationCards({ x, data, slug }: { x: IntegrationsData; data: Data; slug: string }) {
  const shell = useShell();
  const words = useCommonWords(x.code?.repos);
  // The workspace's own agents with their token, not every account of the
  // installation: another workspace's isn't connected here.
  const mine = new Set(data.workspaces?.workspaces.find((w) => w.slug === slug)?.agents.map((a) => a.account) ?? []);
  const agents = data.accounts?.cuentas.filter((a) => a.tokenSet && mine.has(a.account)).length ?? 0;
  const github = x.code?.github ?? null;

  const role = (r: RoleKey): [Tone, string] => {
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
    if (r === 'issues' && id === 'linear') {
      const scope = x.linear?.scope;
      if (x.issues?.integration === 'linear') return [true, `● En uso · ${scope?.teamKey ?? ''}`];
      if (scope) return [true, `● Conectado · ${scope.teamKey}`];
      return x.linear?.connections.some((c) => c.check?.ok) ? [null, 'Falta el equipo'] : [null, 'Disponible'];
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

function Github({ x, data, slug }: { x: IntegrationsData; data: Data; slug: string }) {
  const shell = useShell();
  const words = useCommonWords(x.code?.repos);
  const queryClient = useQueryClient();
  const change = useChange();
  const [busy, setBusy] = useState(false);
  const view = useSettingsView().workspace;
  const workspace = view === 'default' ? null : view;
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
  // Neither App nor token (#610): to choose again.
  const removeCode = () => {
    const what = x.code?.app ? `la GitHub App ${x.code.app.slug}` : x.code?.credential ? 'el token' : 'la App sin instalar';
    if (!confirm(`¿Quitar ${what}? ronin deja de trabajar en GitHub hasta que tenga una App o un token.`)) return;
    void change(async () => {
      const next = (await ok(client.api.settings.integrations.code.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData;
      put(next);
      shell.toast(`Quitaste ${what}: elige una App o un token.`);
    });
  };
  const setToken = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      el.disabled = true;
      const next = (await ok(client.api.settings.integrations.code.token.$post({ ...queryOf(workspace), json: { token } }))) as unknown as IntegrationsData;
      el.value = '';
      put(next);
      shell.toast(`Guardado: el código va con el token de ${next.code?.github?.login ?? 'GitHub'} desde ahora.`);
    });
  // ronin's GitHub App (#610): the manifest, posted to GitHub by the browser.
  const [appForm, setAppForm] = useState<{ owner: string; name: string; hooks: string } | null>(null);
  const createApp = () =>
    change(async () => {
      if (!appForm) return;
      const made = (await ok(client.api.settings.integrations.code.app.manifest.$post({ ...queryOf(workspace), json: appForm }))) as unknown as {
        action: string;
        manifest: string;
      };
      const form = document.createElement('form');
      form.method = 'post';
      form.action = made.action;
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = 'manifest';
      field.value = made.manifest;
      form.appendChild(field);
      document.body.appendChild(form);
      form.submit();
    });
  useEffect(() => {
    const back = new URLSearchParams(location.search);
    const outcome = back.get('app');
    if (!outcome) return;
    if (outcome === 'instalada') shell.toast(`Listo: ronin trabaja en GitHub como su App desde ahora.`);
    else shell.toast(`No se pudo terminar la GitHub App: ${back.get('motivo') ?? 'GitHub no respondió'}`);
    history.replaceState(null, '', location.pathname);
  }, [shell]);
  const test = async () => {
    setBusy(true);
    await queryClient.invalidateQueries({ queryKey: KEY });
    setBusy(false);
    shell.toast('Probado: lo de abajo es lo que respondió recién.');
  };

  const code = x.code?.integration === 'github' ? x.code : null;
  const repos = code?.repos.length ? code.repos.join(', ') : 'Ninguno todavía.';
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

  return (
    <>
      <p className="lead">
        Los repositorios, las ramas y los {words.change.many}, y si se elige, también los issues: con la misma conexión, sin otra credencial.
      </p>
      <Missing x={x} />

      <section className="aj-sec int-role" data-role="Código">
        <h2>
          Código{' '}
          {code?.credential && github?.ok ? <Chip good>● Conectado</Chip> : <Chip good={false}>{code?.credential ? '○ No responde' : '○ Falta el token'}</Chip>}
        </h2>
        <div className="aj-card">
          <Row
            label="Identidad de ronin"
            desc={
              code?.app
                ? `La GitHub App ${code.app.slug}: lo que escribe ronin aparece como ${code.app.slug}[bot].`
                : code?.identity?.kind === 'service'
                  ? `Una cuenta de servicio, ${code.identity.login}: lo que escribe ronin aparece a su nombre.`
                  : code?.identity?.kind === 'person'
                    ? `La cuenta de una persona, ${code.identity.login}: lo que escribe ronin sale a su nombre.`
                    : github?.login
                      ? `La cuenta ${github.login}.`
                      : 'Una GitHub App o una cuenta de servicio, con acceso a los repositorios.'
            }
            ctl={answers}
            src={
              <button data-inttest disabled={busy} onClick={test}>
                {busy ? 'Probando…' : 'Probar ahora'}
              </button>
            }
          />
          {code?.shared ? (
            <p className="aj-note" data-intshared>
              Este workspace usa el GitHub del workspace principal. Para darle el suyo (otra App, u otro token), quítalo aquí y elige: el principal no cambia.
            </p>
          ) : null}
          {code?.identity?.kind === 'person' && code.people === 'many' ? (
            <p className="aj-note warn" data-intperson>
              Es la cuenta de {code.identity.person ? `una persona del equipo (${code.identity.person})` : 'una persona'}: lo que ronin escribe sale a su
              nombre, y esa persona no puede aprobar los {words.change.many} que abre ronin. Con más de una persona, la identidad de ronin es una GitHub App o
              una cuenta de servicio: quita el token y elige una GitHub App o el token de una cuenta propia de ronin.
            </p>
          ) : null}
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
          {code?.app ? (
            <Row
              label="Instalación"
              desc="Los repositorios donde trabaja ronin son los de la instalación de la App. Se cambian en GitHub."
              ctl={
                <div className="aj-inline">
                  <a className="btn-s" href={`${code.app.url}/installations/new`} target="_blank" rel="noopener">
                    Cambiar los repositorios
                  </a>
                  <button className="btn-s danger" data-intcoderemove disabled={!x.key} onClick={removeCode}>
                    Quitar la App
                  </button>
                </div>
              }
            />
          ) : null}
          {code?.pendingApp ? (
            <Row
              label="Falta instalarla"
              desc={`La App ${code.pendingApp.slug} ya está creada: falta instalarla en los repositorios. Al volver, ronin trabaja como ella.`}
              ctl={
                <div className="aj-inline">
                  <a className="btn-s primary" href={code.pendingApp.install}>
                    Instalar la App
                  </a>
                  <button className="btn-s danger" data-intcoderemove disabled={!x.key} onClick={removeCode}>
                    Descartar
                  </button>
                </div>
              }
            />
          ) : null}
          {!x.personal && !code?.credential && !code?.pendingApp ? (
            appForm ? (
              <div className="int-app" data-intapp>
                <label className="field">
                  <span>Organización</span>
                  <input
                    className="aj-in"
                    placeholder="Vacío: tu cuenta"
                    value={appForm.owner}
                    onChange={(e) => setAppForm({ ...appForm, owner: e.target.value })}
                  />
                  <small>Donde se crea la App. Solo se instala en esa cuenta u organización.</small>
                </label>
                <label className="field">
                  <span>Nombre de la App</span>
                  <input className="aj-in" maxLength={34} value={appForm.name} onChange={(e) => setAppForm({ ...appForm, name: e.target.value })} />
                  <small>Lo que escribe ronin aparece como este nombre con [bot].</small>
                </label>
                <label className="field wide">
                  <span>Dirección pública de ronin</span>
                  <input
                    className="aj-in mono"
                    placeholder="https://ronin.example.com"
                    value={appForm.hooks}
                    onChange={(e) => setAppForm({ ...appForm, hooks: e.target.value })}
                  />
                  <small>Con https://. Ahí manda GitHub los webhooks de la App.</small>
                </label>
                <div className="actions">
                  <button className="btn-s primary" disabled={!x.key || !appForm.name.trim() || !appForm.hooks.trim()} onClick={createApp}>
                    Crear la App en GitHub
                  </button>
                  <button className="btn-s" onClick={() => setAppForm(null)}>
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <Row
                label="Trabajar como una GitHub App"
                desc="En vez de una cuenta con su token: sin ocupar un asiento, con tokens que vencen en una hora y se renuevan solos, y con los webhooks de la App. GitHub pide confirmar la App y después elegir los repositorios."
                ctl={
                  <button
                    className="btn-s"
                    data-intappstart
                    disabled={!x.key}
                    onClick={() => setAppForm({ owner: '', name: 'ronin', hooks: x.publicUrl ?? '' })}
                  >
                    Crear una GitHub App
                  </button>
                }
              />
            )
          ) : null}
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
          ) : code?.app || code?.pendingApp ? null : code?.credential ? (
            <Row
              label="Token"
              desc="Un PAT fine-grained de la cuenta de ronin. Para cambiarlo, o pasar a una GitHub App, quítalo y elige de nuevo."
              ctl={
                <button className="btn-s danger" data-intcoderemove disabled={!x.key} onClick={removeCode}>
                  Quitar el token
                </button>
              }
            />
          ) : (
            <Row
              label="Conectar con un token"
              desc="Un PAT fine-grained de una cuenta de ronin, en vez de la App. Se prueba contra GitHub antes de guardarlo, y vale desde ahora, sin reiniciar."
              ctl={
                <input
                  className="aj-in mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  data-intcodetoken
                  placeholder="github_pat_…"
                  aria-label="Token de GitHub"
                  disabled={!x.key}
                  ref={onCommit(setToken)}
                />
              }
            />
          )}
        </div>
      </section>

      <WorkspaceRepos data={data} slug={slug} />

      <section className="aj-sec int-role" data-role="Issues">
        <h2>Issues {x.issues?.integration === 'github' ? <Chip good>● En uso</Chip> : <Chip good={null}>Sin usar</Chip>}</h2>
        <div className="aj-card">
          {x.issues?.integration === 'github' ? (
            <>
              <Row label="GitHub Issues" desc="Los issues de los repositorios del código, con la misma conexión." ctl={answers} />
              <Row label="Alcance" desc="Los repositorios del workspace." ctl={<span className="aj-ro">{repos}</span>} />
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
                  ? `Los issues vienen de ${x.issues.name}: para usar los de GitHub, primero hay que dejar de usar esa.`
                  : x.options.github
                    ? 'Los issues de los repositorios del código, con la misma conexión de GitHub. ronin no la elige solo.'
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

// The workspace's Claude: which accounts run its tasks (each one's token is
// the installation's, shared by every workspace that uses it), and the models.
function Claude({ d, data, slug }: { d: Page; data: Data; slug: string }) {
  const shell = useShell();
  const change = useChange();
  const queryClient = useQueryClient();
  const w = data.workspaces?.workspaces.find((x) => x.slug === slug);
  // Its account is its token (#713): the one that runs its tasks.
  const mine = w?.agents.find((a) => a.default) ?? w?.agents[0];
  const card = data.accounts?.cuentas.find((c) => c.account === mine?.account);
  const connected = Boolean(mine && card?.tokenSet);
  // The page reads three answers; written one by one, it's drawn in between
  // with half of them (an account without token, an empty field). So all
  // three come first and go in at once.
  const after = async (next: unknown) => {
    const workspace = slug === 'default' ? null : slug;
    const [integrations, accounts] = await Promise.all([
      ok(client.api.settings.integrations.$get(queryOf(workspace))),
      ok(client.api.settings.accounts.$get()),
    ]);
    queryClient.setQueryData(['settings', 'workspaces'], next);
    queryClient.setQueryData(keyOf(workspace), integrations);
    queryClient.setQueryData(['settings', 'accounts'], accounts);
  };
  const connect = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      el.disabled = true;
      await after(await ok(client.api.settings.workspaces[':slug'].claude.$post({ param: { slug }, json: { token } })));
      el.value = '';
      shell.toast(`Guardado: ${w?.name ?? 'el workspace'} queda conectado a Claude.`);
    });
  const remove = () =>
    change(async () => {
      if (!confirm(`¿Quitar la cuenta de Claude de ${w?.name ?? 'este workspace'}? ronin no toma trabajo en sus repositorios hasta que conectes otra.`)) return;
      await after(await ok(client.api.settings.workspaces[':slug'].claude.remove.$post({ param: { slug } })));
      shell.toast('Listo: sin cuenta de Claude, ronin no toma trabajo en este workspace.');
    });
  const setAgent = (json: {
    model?: string | null;
    effort?: string | null;
    tiers?: Partial<Record<'fast' | 'normal', { model?: string | null; effort?: string | null }>>;
  }) =>
    change(async () => {
      queryClient.setQueryData(['settings', 'workspaces'], await ok(client.api.settings.workspaces[':slug'].agent.$post({ param: { slug }, json })));
    });
  const general = (key: string) => d.valores.find((v) => v.key === key);
  const model = general('agent.model');
  const effort = general('agent.effort');
  const tokenInput = (
    <input
      className="aj-in mono"
      type="password"
      autoComplete="off"
      spellCheck={false}
      data-intclaudetoken
      placeholder="sk-ant-oat…"
      aria-label="Token de Claude"
      ref={onCommit(connect)}
    />
  );
  return (
    <>
      <p className="lead">
        La cuenta de Claude que corre las tareas de {w?.name ?? 'este workspace'}, con su token: sácalo con{' '}
        <code>docker compose exec ronin claude setup-token</code> y pégalo aquí. Dura un año y no se vuelve a mostrar.{plansLead(data.accounts)}
      </p>
      {data.integrations ? <Missing x={data.integrations} /> : null}
      <Sec title="Cuenta">
        {connected ? (
          <Row
            label={mine!.name}
            desc={
              <>
                <span className="ok-t">● Conectada</span> · corre las tareas de sus repositorios.
              </>
            }
            ctl={
              <button className="btn-s danger" data-intclauderemove onClick={() => void remove()}>
                Quitar
              </button>
            }
          />
        ) : mine ? (
          <Row
            label={mine.name}
            desc="Sin token: no corre tareas hasta que pegues el suyo."
            ctl={
              <span className="aj-ctl-row">
                {tokenInput}
                <button className="btn-s danger" data-intclauderemove onClick={() => void remove()}>
                  Quitar
                </button>
              </span>
            }
          />
        ) : (
          <Row label="Conectar" desc="Con el token, la cuenta corre las tareas de sus repositorios." ctl={tokenInput} />
        )}
      </Sec>
      {w ? (
        <Sec
          title={`Modelo en ${w.name}`}
          lead="Cada tarea corre con el de su nivel. Vacío: el general, de abajo, para el profundo; para los otros, el que ronin trae para cada tarea."
        >
          {(['deep', 'normal', 'fast'] as const).map((tier) => {
            const now = tier === 'deep' ? w.agent : w.agent?.tiers?.[tier];
            return (
              <Row
                key={tier}
                label={TIER_NAME[tier]}
                desc={TIER_HELP[tier]}
                ctl={
                  <span className="aj-ctl-row">
                    {(
                      [
                        ['model', 'Modelo', model],
                        ['effort', 'Esfuerzo', effort],
                      ] as const
                    ).map(([key, label, setting]) => (
                      <select
                        key={key}
                        className="aj-in"
                        aria-label={`${label} del nivel ${TIER_NAME[tier].toLowerCase()} en ${w.name}`}
                        data-ajwsmodel={tier === 'deep' ? key : `${tier}.${key}`}
                        value={now?.[key] ?? ''}
                        onChange={(event) => {
                          const value = event.target.value || null;
                          void setAgent(tier === 'deep' ? { [key]: value } : { tiers: { [tier]: { [key]: value } } });
                        }}
                      >
                        <option value="">{tier === 'deep' ? `El general (${String(setting?.value ?? '—')})` : 'El de cada tarea'}</option>
                        {(setting?.options ?? []).map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    ))}
                  </span>
                }
              />
            );
          })}
        </Sec>
      ) : null}
      {mine?.account ? <AccountCards d={data.accounts} only={[mine.account]} tokens={false} /> : null}
      <AgentModels d={d} />
    </>
  );
}

// Linear in the workspace (#501): the connection (one per Linear
// organization, the installation's, shared by the workspaces that use it),
// and the workspace's team. Choosing Linear for its issues comes when ronin
// can take work from it.
function Linear({ x }: { x: IntegrationsData }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const words = useCommonWords(x.issues?.repos ?? x.code?.repos);
  const view = useSettingsView().workspace;
  const workspace = view === 'default' ? null : view;
  const put = (next: IntegrationsData) => queryClient.setQueryData(keyOf(workspace), next);
  const linear = x.linear ?? { connections: [], scope: null, suggested: null };
  // The workspace's connection (#713): one, of one Linear organization.
  const current = linear.connections[0] ?? null;

  const setKey = (el: HTMLInputElement) =>
    change(async () => {
      const key = el.value.trim();
      if (!key) return;
      el.disabled = true;
      const next = (await ok(client.api.settings.integrations.linear.key.$post({ ...queryOf(workspace), json: { key } }))) as unknown as IntegrationsData;
      el.value = '';
      put(next);
      shell.toast(
        next.linear?.scope
          ? `Guardado: Linear queda conectado, con el equipo ${next.linear.scope.teamKey}.`
          : 'Guardado: falta elegir el equipo de este workspace.',
      );
    });
  const setTeam = (team: string) =>
    change(async () => {
      if (!current || !team) return;
      const next = (await ok(
        client.api.settings.integrations.linear.team.$post({ ...queryOf(workspace), json: { connection: current.id, team } }),
      )) as unknown as IntegrationsData;
      put(next);
      shell.toast(`Guardado: el equipo es ${next.linear?.scope?.teamName ?? ''}.`);
    });
  // "Usar Linear" (#501, B6c): the workspace's issues on its team.
  const inUse = x.issues?.integration === 'linear';
  const chooseLinear = () =>
    change(async () => {
      const next = (await ok(client.api.settings.integrations.issues.linear.$post(queryOf(workspace)))) as unknown as IntegrationsData;
      put(next);
      shell.toast(
        next.ready
          ? `Listo: los issues son los del equipo ${next.linear?.scope?.teamKey ?? ''} de Linear. ronin toma trabajo desde el próximo tick.`
          : `Listo: los issues son los de Linear. Falta todavía ${missingText(next.missing)}.`,
      );
    });
  const stopLinear = () =>
    change(async () => {
      if (!confirm('¿Dejar de usar Linear para los issues? ronin no toma trabajo hasta que se elija otra integración de issues.')) return;
      put((await ok(client.api.settings.integrations.issues.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: sin integración de issues, ronin no toma trabajo.');
    });

  const removeKey = () =>
    change(async () => {
      if (
        !confirm(
          inUse
            ? '¿Quitar Linear de este workspace? Sus issues son los de Linear: ronin no toma trabajo hasta que conectes otra key o elijas otra integración.'
            : '¿Quitar Linear de este workspace? Sus repositorios dejan de leer ciclos, proyectos y personas de Linear.',
        )
      )
        return;
      put((await ok(client.api.settings.integrations.linear.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: el workspace queda sin Linear.');
    });
  const status = (c: (typeof linear.connections)[number]) =>
    !c.credential ? (
      <span className="bad">○ Sin key</span>
    ) : c.check?.ok ? (
      <span className="ok-t">● Responde</span>
    ) : (
      <span className="bad">○ {c.check?.error ?? 'No responde'}</span>
    );
  const keyInput = (
    <input
      className="aj-in mono"
      type="password"
      autoComplete="off"
      spellCheck={false}
      data-intlinearkey
      placeholder="lin_api_…"
      aria-label="API key de Linear"
      disabled={!x.key}
      ref={onCommit((el: HTMLInputElement) => setKey(el))}
    />
  );

  return (
    <>
      <p className="lead">
        Los issues de un equipo de Linear. La conexión es de la instalación, una por organización de Linear, con su API key cifrada en la base: la comparten los
        workspaces que la usan, y cada uno elige su equipo. Con el equipo elegido, todos sus repositorios usan esta conexión también para los ciclos, los
        proyectos, las reuniones y las exploraciones.
      </p>
      <Sec
        title="Conexión"
        lead="Una API key personal de Linear (Settings → Security & access → API keys), de una sola organización. Se prueba contra Linear antes de guardarla. Para usar otra, quita la actual."
      >
        {current ? (
          <Row
            label={current.check?.org ? current.check.org.name : current.name}
            desc={
              <>
                {status(current)}
                {current.check?.user ? ` · la key de ${current.check.user}.` : null}
              </>
            }
            ctl={
              current.credential ? (
                <button className="btn-s danger" data-intlinearremove disabled={!x.key} onClick={() => void removeKey()}>
                  Quitar
                </button>
              ) : (
                keyInput
              )
            }
          />
        ) : (
          <Row label="Conectar" desc="Con la key, ronin lee los equipos que ve." ctl={keyInput} />
        )}
      </Sec>
      {current?.check?.teams?.length ? (
        <Sec title="Equipo" lead="De dónde salen los issues de este workspace.">
          <Row
            label="Equipo"
            desc={current.check.org ? `De ${current.check.org.name}.` : undefined}
            ctl={
              <select
                className="aj-in"
                aria-label="Equipo de Linear"
                data-intlinearteam
                value={linear.scope?.teamId ?? ''}
                onChange={(event) => void setTeam(event.target.value)}
              >
                {linear.scope ? null : <option value="">Elegir…</option>}
                {current.check.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.key})
                  </option>
                ))}
              </select>
            }
          />
        </Sec>
      ) : null}
      <Sec title="Issues">
        <Row
          label="Usar Linear para los issues"
          desc={
            inUse
              ? `Los issues del workspace son los del equipo ${linear.scope?.teamKey ?? ''}: ronin refleja ahí su estado, ${words.change.the} y los bloqueos.`
              : x.issues
                ? `Los issues vienen de ${x.issues.name}: para usar los de Linear, primero hay que dejar de usar esa.`
                : linear.scope
                  ? `Los issues del equipo ${linear.scope.teamKey}: se delegan desde el tablero, y ronin refleja en Linear su estado, ${words.change.the} y los bloqueos. ronin no la elige solo.`
                  : 'Hace falta conectar Linear y elegir el equipo de este workspace.'
          }
          ctl={
            inUse ? (
              <button className="btn-s danger" data-intlinearremove onClick={stopLinear}>
                Dejar de usar
              </button>
            ) : (
              <button className="btn-s primary" data-intlinearissues disabled={!linear.scope || Boolean(x.issues)} onClick={chooseLinear}>
                Usar Linear
              </button>
            )
          }
        />
      </Sec>
    </>
  );
}
