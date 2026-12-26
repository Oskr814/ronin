import { when } from '@apps/dashboard/src/lib/format.js';
import { useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { WorkspaceRepos } from '@apps/dashboard/src/pages/settings/WorkspaceRepos.js';
import { Chip } from './Chip.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { useTour } from '@apps/dashboard/src/pages/settings/components/Tour/context.js';
import { Missing } from './Missing.js';
import { useGithub } from './useGithub.js';
import { TokenField } from '@apps/dashboard/src/pages/settings/TokenField.js';

// tone: keep (repo es el nombre del scope en GitHub)
const TOKEN_HELP = 'Un token classic con el scope repo';

export function Github({ x, data, slug }: { x: IntegrationsData; data: Data; slug: string }) {
  const { words, busy, chooseGithub, stopIssues, removeCode, setToken, refused, appForm, setAppForm, createApp, test } = useGithub(x);

  const code = x.code?.integration === 'github' ? x.code : null;
  const repos = code?.repos.length ? code.repos.join(', ') : 'Ninguno todavía.';
  const github = code?.github ?? null;
  const days = github?.expires ? Math.floor((Date.parse(github.expires) - Date.now()) / 86_400_000) : null;
  const answers = github ? (
    github.ok ? (
      <span className="ok-t">
        ● Responde{days === null ? '' : days < 1 ? ' · vence en menos de un día' : ` · vence en ${days} ${days === 1 ? 'día' : 'días'}`}
      </span>
    ) : (
      <span className="bad">○ {github.error ?? 'No responde'}</span>
    )
  ) : (
    <span className="bad">○ Sin credencial</span>
  );

  const snap = useSnapshot();
  const me = snap?.me ?? '';
  const tour = useTour();
  // GitHub makes the token: with the scope already marked.
  const newToken = (
    <a href={`${snap?.githubWeb ?? 'https://github.com'}/settings/tokens/new?scopes=repo&description=ronin`} target="_blank" rel="noopener noreferrer">
      Créalo en GitHub
    </a>
  );
  const connected = Boolean(code?.credential || code?.pendingApp);
  // GitHub refuses an App named as an account, and «ronin» is one (#1393).
  const appName = x.personal && me ? `ronin-${me}`.slice(0, 34) : 'ronin';

  return (
    <>
      <p className="lead">
        Los repositorios, las ramas y los {words.change.many}, y si se elige, también los issues: con la misma conexión, sin otra credencial.
      </p>
      <Missing x={x} />

      <section className="aj-sec int-role" data-role="Código">
        <h2>
          Código{' '}
          {code?.credential && github?.ok ? (
            <Chip good>● Conectado</Chip>
          ) : (
            <Chip good={code?.credential ? false : null}>{code?.credential ? '○ No responde' : 'Falta conectar'}</Chip>
          )}
        </h2>
        <div className="aj-card">
          {connected ? (
            <Row
              label="Identidad en GitHub"
              desc={
                code?.app
                  ? `La GitHub App ${code.app.slug}: lo que escribe el agente aparece como ${code.app.slug}[bot].`
                  : code?.identity?.kind === 'service'
                    ? `Una cuenta de servicio, ${code.identity.login}: lo que escribe el agente aparece a su nombre.`
                    : code?.identity?.kind === 'person'
                      ? `La cuenta de una persona, ${code.identity.login}: lo que escribe el agente sale a su nombre.`
                      : github?.login
                        ? `La cuenta ${github.login}.`
                        : 'Una GitHub App o una cuenta de servicio, con acceso a los repositorios.'
              }
              ctl={answers}
              src={
                <button data-inttest disabled={busy} onClick={() => void test()}>
                  {busy ? 'Probando…' : 'Probar ahora'}
                </button>
              }
            />
          ) : null}
          {github?.fineGrained ? (
            <p className="aj-note warn" data-intfinegrained>
              Es un token fine-grained: no puede leer los checks de {words.change.a}, así que no se sabe si pasaron. Quítalo y conecta uno classic.
            </p>
          ) : null}
          {code?.shared ? (
            <p className="aj-note" data-intshared>
              Este workspace usa el GitHub del workspace principal. Para darle el suyo (otra App, u otro token), quítalo aquí y elige: el principal no cambia.
            </p>
          ) : null}
          {code?.identity?.kind === 'person' && code.people === 'many' ? (
            <p className="aj-note warn" data-intperson>
              Es la cuenta de {code.identity.person ? `una persona del equipo (${code.identity.person})` : 'una persona'}: lo que escribe el agente sale a su
              nombre, y esa persona no puede aprobar los {words.change.many} que abre el agente. Con más de una persona, la identidad es una GitHub App o una
              cuenta de servicio: quita el token y elige una GitHub App o el token de una cuenta solo para esto.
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
              desc="Los repositorios donde se trabaja son los de la instalación de la App. Se cambian en GitHub."
              ctl={
                <div className="aj-inline">
                  <a className="btn-s" href={`${code.app.url}/installations/new`} target="_blank" rel="noopener">
                    Cambiar los repositorios
                  </a>
                  <button className="btn-s" data-intcoderemove disabled={!x.key} onClick={removeCode}>
                    Quitar la App
                  </button>
                </div>
              }
            />
          ) : null}
          {code?.pendingApp ? (
            <>
              <TourTip step="code" title="Instala la App">
                GitHub pregunta en qué repositorios. Al volver, sigue el tour.
              </TourTip>
              <Row
                label="Falta instalarla"
                desc={`La App ${code.pendingApp.slug} ya está creada: falta instalarla en los repositorios. Al volver, ya se trabaja como ella.`}
                ctl={
                  <div className="aj-inline">
                    <a className="btn-s primary" href={code.pendingApp.install}>
                      Instalar la App
                    </a>
                    <button className="btn-s" data-intcoderemove disabled={!x.key} onClick={removeCode}>
                      Descartar
                    </button>
                  </div>
                }
              />
            </>
          ) : null}
          {code?.app || code?.pendingApp ? null : code?.credential ? (
            <Row
              label="Token"
              desc="El de la cuenta con la que se trabaja. Para cambiarlo, o pasar a una GitHub App, quítalo y elige de nuevo."
              ctl={
                <button className="btn-s" data-intcoderemove disabled={!x.key} onClick={removeCode}>
                  Quitar el token
                </button>
              }
            />
          ) : (
            <>
              <TourTip step="code" title="Conecta GitHub con un token">
                {newToken}: es un token classic, con el permiso ya marcado. Elige cuándo vence, genéralo y pégalo aquí.
              </TourTip>
              <Row
                label="Conectar con un token"
                desc={
                  <>
                    {TOKEN_HELP}, {x.personal ? 'tuyo o ' : ''}de una cuenta de servicio. Alcanza los repositorios de esa cuenta; se trabaja solo en los que
                    agregues. {tour.on && tour.step === 'code' ? null : <>{newToken}.</>}
                  </>
                }
                ctl={<TokenField label="Token de GitHub" placeholder="ghp_…" data-intcodetoken disabled={!x.key} onSave={(el) => void setToken(el)} />}
                wide={
                  refused ? (
                    <div className="conn-err" role="alert">
                      No se guardó: {refused}
                    </div>
                  ) : undefined
                }
              />
            </>
          )}
          {!code?.credential && !code?.pendingApp ? (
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
                  <small>Lo que escribe el agente aparece como este nombre con [bot].</small>
                </label>
                {x.webhooks === false ? null : (
                  <label className="field wide">
                    <span>Dirección pública de la instalación</span>
                    <input
                      className="aj-in mono"
                      placeholder="https://ronin.example.com"
                      value={appForm.hooks}
                      onChange={(e) => setAppForm({ ...appForm, hooks: e.target.value })}
                    />
                    <small>Con https://. Ahí manda GitHub los webhooks de la App.</small>
                  </label>
                )}
                <div className="actions">
                  <button
                    className="btn-s primary"
                    disabled={!x.key || !appForm.name.trim() || (x.webhooks !== false && !appForm.hooks.trim())}
                    onClick={() => void createApp()}
                  >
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
                desc={`En vez de una cuenta con su token: sin ocupar un asiento, con tokens que vencen en una hora y se renuevan solos${x.webhooks === false ? '' : ', y con los webhooks de la App'}. GitHub pide confirmar la App y después elegir los repositorios.`}
                ctl={
                  <button
                    className="btn-s"
                    data-intappstart
                    disabled={!x.key}
                    onClick={() => setAppForm({ owner: '', name: appName, hooks: x.publicUrl ?? '' })}
                  >
                    Crear una GitHub App
                  </button>
                }
              />
            )
          ) : null}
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
                desc="Sin integración de issues, no se toma trabajo hasta que se elija otra."
                ctl={
                  <button className="btn-s" data-intissuesremove onClick={() => void stopIssues()}>
                    Dejar de usar
                  </button>
                }
              />
            </>
          ) : (
            <>
              <TourTip step="issues" title="¿Tus issues están en GitHub?" act={{ text: 'Están en otro lado', run: tour.next }}>
                Se usan con esta misma conexión. También pueden venir de Linear o JIRA.
              </TourTip>
              <Row
                label="GitHub Issues"
                desc={
                  x.issues
                    ? `Los issues vienen de ${x.issues.name}: para usar los de GitHub, primero hay que dejar de usar esa.`
                    : x.options.github
                      ? 'Los issues de los repositorios del código, con la misma conexión de GitHub. No se elige sola.'
                      : 'Hace falta que el código sea de GitHub, con su credencial.'
                }
                ctl={
                  <button className="btn-s primary" data-intgithubissues disabled={!x.options.github || Boolean(x.issues)} onClick={() => void chooseGithub()}>
                    Usar GitHub Issues
                  </button>
                }
              />
            </>
          )}
        </div>
      </section>
    </>
  );
}
