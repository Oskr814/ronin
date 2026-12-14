import { when } from '@apps/dashboard/src/lib/format.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { WorkspaceRepos } from '@apps/dashboard/src/pages/settings/WorkspaceRepos.js';
import { Chip } from './Chip.js';
import { Missing } from './Missing.js';
import { useGithub } from './useGithub.js';

export function Github({ x, data, slug }: { x: IntegrationsData; data: Data; slug: string }) {
  const { words, busy, chooseGithub, stopIssues, removeCode, setToken, appForm, setAppForm, createApp, test } = useGithub(x);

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
              <button data-inttest disabled={busy} onClick={() => void test()}>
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
                  <button className="btn-s primary" disabled={!x.key || !appForm.name.trim() || !appForm.hooks.trim()} onClick={() => void createApp()}>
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
                  ref={onCommit((el) => void setToken(el))}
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
                  <button className="btn-s danger" data-intissuesremove onClick={() => void stopIssues()}>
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
                <button className="btn-s primary" data-intgithubissues disabled={!x.options.github || Boolean(x.issues)} onClick={() => void chooseGithub()}>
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
