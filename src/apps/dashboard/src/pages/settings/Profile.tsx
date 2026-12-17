import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { setTheme, useRepoColor, useShell, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { onCommit, Row, Sec, Switch, useChange } from './parts.js';
import { events, type Notifications as NotificationsData, type Page } from './model.js';

// Tu cuenta: everyone's own, admin or not.

export function Profile({ d }: { d: Page }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const p = d.perfil;
  const dark = document.documentElement.dataset.theme !== 'light';
  const save = (patch: Record<string, unknown>) =>
    change(async () => {
      const { perfil } = (await ok(client.api.settings.profile.$post({ json: patch }))) as { perfil: Page['perfil'] };
      queryClient.setQueryData<Page>(['settings'], (x) => x && { ...x, perfil });
      shell.toast('Guardado.');
    });
  const theme = (t: 'dark' | 'light') => change(async () => setTheme(t));
  return (
    <>
      <h1>Perfil</h1>
      <p className="lead">Cómo te ve ronin. Tu usuario viene de GitHub.</p>
      <Sec title="Tú">
        <Row
          label={<span className="aj-me">{d.me.login}</span>}
          desc="GitHub"
          ctl={<span className={`aj-pill${d.me.admin ? ' admin' : ''}`}>{d.me.admin ? 'Administrador' : 'Miembro'}</span>}
        />
        <Row
          label="Nombre"
          desc="Con el que apareces en los correos y en lo que ronin propone."
          ctl={
            <input
              className="aj-in"
              maxLength={120}
              data-ajme="name"
              defaultValue={p.name ?? ''}
              placeholder={d.me.login}
              aria-label="Nombre"
              ref={onCommit((el) => void save({ name: el.value }))}
            />
          }
        />
        <Row
          label="Correo"
          desc="Con el que entras y adonde te escribe ronin: lo que eliges en Notificaciones. Lo cambia un administrador, en Usuarios."
          ctl={
            <span className="aj-ro" data-ajme="email">
              {p.email ?? 'Sin correo'}
            </span>
          }
        />
      </Sec>
      <Access />
      <MyAccounts />
      {d.linear.length > 0 && (
        <Sec title="Linear" lead="Quién eres en el equipo de Linear de cada workspace, para sugerirte como líder de un proyecto o como asignado.">
          {d.linear.map((t) => {
            // The workspace's, or what was chosen before in one of its repos.
            const mine = p.linear?.[t.key] ?? t.repos.map((r) => p.linear?.[r]).find(Boolean);
            return (
              <Row
                key={t.key}
                label={t.name}
                desc={`${t.workspace ? `${t.workspace} · ` : ''}equipo ${t.team}`}
                ctl={
                  <select
                    className="aj-in"
                    data-ajlinear={t.key}
                    aria-label={`Tu usuario en ${t.team}`}
                    defaultValue={mine && t.people.some((x) => x.id === mine.id) ? mine.id : ''}
                    ref={onCommit((el) => void save({ linear: { key: t.key, id: el.value || null } }))}
                  >
                    <option value="">—</option>
                    {t.people.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                }
              />
            );
          })}
        </Sec>
      )}
      <Sec title="Interfaz">
        <Row
          label="Tema"
          desc="Solo en este navegador."
          ctl={
            <div className="aj-seg">
              <button data-ajtheme="dark" aria-pressed={dark} onClick={() => void theme('dark')}>
                Oscuro
              </button>
              <button data-ajtheme="light" aria-pressed={!dark} onClick={() => void theme('light')}>
                Claro
              </button>
            </div>
          }
        />
      </Sec>
    </>
  );
}

// What this session sees and why (#106): everything as an admin, or the
// repos where its role in ronin isn't none (#834).
const ROLE: Record<string, string> = { todo: 'Todo', reuniones: 'Reuniones', lectura: 'Lectura' };
function Access() {
  const access = useSnapshot()?.access;
  const repoColor = useRepoColor();
  if (!access) return null;

  if (access.admin)
    return (
      <Sec title="Tu acceso">
        <Row label="Todos los repositorios" desc="Eres administrador del tablero." ctl={null} />
      </Sec>
    );

  return (
    <Sec title="Tu acceso" lead="Los repositorios en los que tienes un rol en ronin. Lo cambia un administrador en el Acceso de cada workspace.">
      {access.repos.map((r) => (
        <Row
          key={r.repo}
          label={
            <>
              <i className="aj-sq" style={{ background: repoColor(r.repo) }} />
              {r.repo}
            </>
          }
          ctl={<span className="aj-pill">{ROLE[r.role] ?? r.role}</span>}
        />
      ))}
    </Sec>
  );
}

// The emails ronin sends the team (#174, stage 4), each person choosing theirs repo by repo.
export function Notifications({ d }: { d: Page }) {
  const shell = useShell();
  const repoColor = useRepoColor();
  const wordsOf = useWords();
  const queryClient = useQueryClient();
  const change = useChange();
  const email = d.perfil.email;
  const toggle = (repo: string, event: string, on: boolean) =>
    change(async () => {
      const { notificaciones } = (await ok(client.api.settings.notifications.$post({ json: { repo, event, on } }))) as { notificaciones: NotificationsData[] };
      queryClient.setQueryData<Page>(['settings'], (x) => x && { ...x, notificaciones });
      shell.toast('Guardado.');
    });
  return (
    <>
      <h1>Notificaciones</h1>
      <p className="lead">
        Qué te avisa ronin, repositorio por repositorio. Lo eliges tú: nadie más lo cambia.{' '}
        {email ? (
          <>
            Llegan a <b>{email}</b>.
          </>
        ) : (
          ''
        )}
      </p>
      {email ? null : (
        <div className="aj-note warn">
          <b>Sin correo.</b> Pídele a un administrador que lo agregue en Usuarios para recibir algo.
        </div>
      )}
      {d.notificaciones.map((n) => (
        <section className="aj-sec" key={n.repo}>
          <h2>
            <i className="aj-sq" style={{ background: repoColor(n.repo) }} />
            {n.repo}
          </h2>
          {n.chosen ? null : <p className="aj-d">Todavía no elegiste: es lo que te llegaba antes (los correos del portal del repositorio y NOTIFY_TO).</p>}
          <div className="aj-card">
            {events(wordsOf(n.repo)).map(([id, name, desc]) => (
              <Row
                key={id}
                label={name}
                desc={desc}
                ctl={
                  <Switch
                    on={n.events.includes(id)}
                    data-ajev={n.repo}
                    data-e={id}
                    disabled={!email}
                    label={`${name} de ${n.repo}`}
                    onToggle={() => void toggle(n.repo, id, !n.events.includes(id))}
                  />
                }
              />
            ))}
          </div>
        </section>
      ))}
      <p className="aj-foot">
        Si nadie del equipo recibe un aviso de un repositorio, va a <code>NOTIFY_TO</code>
        {d.notifyTo ? ` (${d.notifyTo})` : ''}, para que nunca se pierda.
      </p>
    </>
  );
}

// «Mis cuentas» (#617): the person's own account in each integration, with a
// token of theirs. With it ronin approves, merges and comments as them from
// the dashboard.
interface MyAccount {
  integration: 'github';
  login: string | null;
  scopes: string | null;
  expiresAt: string | null;
  connectedAt: string;
}

function MyAccounts() {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const KEY = ['my-accounts'];
  const cuentas = useQuery({
    queryKey: KEY,
    queryFn: async () => ((await ok(client.api.settings['my-accounts'].$get())) as { cuentas: MyAccount[] }).cuentas,
  }).data;
  const github = cuentas?.find((c) => c.integration === 'github') ?? null;
  const days = github?.expiresAt ? Math.round((Date.parse(github.expiresAt) - Date.now()) / 86_400_000) : null;
  const connect = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      el.disabled = true;
      const { cuentas: next } = (await ok(client.api.settings['my-accounts'].github.$post({ json: { token } }))) as { cuentas: MyAccount[] };
      el.value = '';
      queryClient.setQueryData(KEY, next);
      shell.toast('Listo: ronin actúa como tú en GitHub con esa cuenta desde ahora.');
    });
  const disconnect = () =>
    change(async () => {
      if (!confirm('¿Quitar tu cuenta de GitHub? Desde el tablero ya no vas a poder aprobar, mergear ni comentar en GitHub a tu nombre.')) return;
      const { cuentas: next } = (await ok(client.api.settings['my-accounts'].github.remove.$post())) as { cuentas: MyAccount[] };
      queryClient.setQueryData(KEY, next);
      shell.toast('Quitada.');
    });
  return (
    <Sec
      title="Mis cuentas"
      lead="Tu propia cuenta en cada integración, con un token tuyo, cifrado en la base. Con ella ronin aprueba, mergea y comenta a tu nombre desde el tablero."
    >
      <Row
        label="GitHub"
        desc={
          github
            ? `Conectada como ${github.login ?? 'tu cuenta'}${github.scopes ? ` (${github.scopes})` : ''}.${days !== null ? ` El token vence en ${days} días.` : ''}`
            : 'Sin conectar: desde el tablero no puedes aprobar, mergear ni comentar en GitHub a tu nombre, y ves solo los repositorios que te dio un administrador. Un token tuyo de GitHub, con acceso a los repositorios.'
        }
        ctl={
          <span className="aj-acc">
            {/* Connected, it's taken out to put another (#713). */}
            {github ? (
              <button className="btn-s danger" onClick={() => void disconnect()}>
                Quitar
              </button>
            ) : (
              <input
                className="aj-in mono"
                type="password"
                autoComplete="off"
                spellCheck={false}
                data-myaccount="github"
                placeholder="github_pat_…"
                aria-label="Token de tu cuenta de GitHub"
                ref={onCommit((el) => void connect(el))}
              />
            )}
          </span>
        }
      />
      {days !== null && days <= 7 ? <p className="aj-d bad">Tu token de GitHub vence pronto: conecta uno nuevo antes de que deje de servir.</p> : null}
    </Sec>
  );
}
