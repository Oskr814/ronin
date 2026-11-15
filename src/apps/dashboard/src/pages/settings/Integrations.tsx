import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { AccountCards, plansLead } from './Accounts.js';
import { AgentModels } from './Values.js';
import { onCommit, Row, Source, useChange } from './parts.js';
import type { Integrations as IntegrationsData, Page } from './model.js';
import type { Data } from './Settings.js';

// Ajustes → Integraciones (#501): what ronin works with, by role. Issues and
// code, one each, and at least one agent are required: until the three are
// there ronin takes no work, and this page and the notice above every page
// say what's missing. The credentials are sealed in the database with
// RONIN_CONNECTIONS_KEY and never come back here: only whether there's one
// and whether it answers.

const KEY = ['settings', 'integrations'];

// A role's state, next to its name.
function Chip({ good, children }: { good: boolean | null; children: ReactNode }) {
  return <span className={good === null ? 'int-chip' : good ? 'int-chip ok' : 'int-chip bad'}>{children}</span>;
}

function Role({ title, chip, lead, children }: { title: string; chip: ReactNode; lead: ReactNode; children: ReactNode }) {
  return (
    <section className="aj-sec int-role" data-role={title}>
      <h2>
        {title} {chip}
      </h2>
      <p className="aj-d">{lead}</p>
      {children}
    </section>
  );
}

export function Integrations({ d, data }: { d: Page; data: Data }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const [busy, setBusy] = useState(false);
  const x = data.integrations;
  if (!x)
    return (
      <>
        <h1>Integraciones</h1>
        <div className="empty">Leyendo…</div>
      </>
    );

  const put = (next: IntegrationsData) => queryClient.setQueryData(KEY, next);
  const agents = data.accounts?.cuentas ?? [];
  const agentReady = !x.missing.includes('agent');

  const chooseGithub = () =>
    change(async () => {
      const next = (await ok(client.api.settings.integrations.issues.github.$post())) as unknown as IntegrationsData;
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
      put((await ok(client.api.settings.integrations.issues.remove.$post())) as unknown as IntegrationsData);
      shell.toast('Listo: sin integración de issues, ronin no toma trabajo.');
    });
  const setToken = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      const next = (await ok(client.api.settings.integrations.code.token.$post({ json: { token } }))) as unknown as IntegrationsData;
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

  if (!x.db)
    return (
      <>
        <h1>Integraciones</h1>
        <p className="lead">
          Las integraciones viven en la base de datos: sin <code>DATABASE_URL</code>, ronin trabaja con lo de <code>.env</code>, como antes.
        </p>
      </>
    );

  const code = x.code;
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
      <h1>Integraciones</h1>
      <p className="lead">
        Con qué trabaja ronin, por rol. Issues, código y al menos un agente son obligatorios: hasta tener los tres, ronin no toma trabajo. Las credenciales se
        guardan cifradas en la base y no se vuelven a mostrar.
      </p>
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

      <Role
        title="Issues"
        chip={x.issues ? <Chip good>● Elegida</Chip> : <Chip good={false}>Falta elegir</Chip>}
        lead="Una, obligatoria: de dónde salen los issues que ronin trabaja. Se elige a mano, también en una instalación que ya existía."
      >
        <div className="aj-card">
          {x.issues ? (
            <>
              <Row
                label="GitHub Issues"
                desc={x.issues.sameAsCode ? 'Con la misma conexión que el código, sin otra credencial.' : x.issues.name}
                ctl={answers}
              />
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
            <>
              <Row
                label="GitHub Issues"
                desc={
                  x.options.github
                    ? 'Los issues de los repos del código, con la misma conexión de GitHub.'
                    : 'Hace falta que el código sea de GitHub, con su credencial.'
                }
                ctl={
                  <button className="btn-s primary" data-intgithubissues disabled={!x.options.github} onClick={chooseGithub}>
                    Usar GitHub Issues
                  </button>
                }
              />
              <Row label="Linear y JIRA" desc="Llegan más adelante, como otra integración de issues." ctl={<span className="aj-ro">Próximamente</span>} />
            </>
          )}
        </div>
      </Role>

      <Role
        title="Código"
        chip={code?.credential && github?.ok ? <Chip good>● Conectado</Chip> : <Chip good={false}>{code?.credential ? 'No responde' : 'Falta conectar'}</Chip>}
        lead="Una, obligatoria: los repos, las ramas y los PRs."
      >
        <div className="aj-card">
          <Row
            label={code ? code.name : 'GitHub'}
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
      </Role>

      <Role
        title="Agentes"
        chip={
          agentReady ? (
            <Chip good>
              ● {agents.filter((a) => a.tokenSet).length} conectado{agents.filter((a) => a.tokenSet).length === 1 ? '' : 's'}
            </Chip>
          ) : (
            <Chip good={false}>Falta conectar</Chip>
          )
        }
        lead={
          <>
            Al menos uno, obligatorio: quienes corren las tareas. Cada cuenta de Claude, una por <code>claudeConfigDir</code> de <code>repos.json</code>,
            necesita su token.{plansLead(data.accounts)} Codex, más adelante.
          </>
        }
      >
        <AccountCards d={data.accounts} />
        <AgentModels d={d} />
      </Role>

      <Role
        title="Avisos"
        chip={x.mail.user && x.mail.password ? <Chip good>● Configurado</Chip> : <Chip good={null}>Opcional</Chip>}
        lead="Opcional: los correos de ronin al equipo y al portal."
      >
        <div className="aj-card">
          <Row
            label="Gmail"
            desc="El remitente de todos los correos de ronin."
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
      </Role>
    </>
  );
}
