import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { refresh } from '@apps/dashboard/src/shell/state.js';
import { Fixed, onCommit, Row, Sec, SectionLink, Switch, useChange } from './parts.js';
import { word, type Page, type Setting, type Value } from './model.js';
import { settings } from './value-words.js';

// The sections made of settings (General, Exploración, Previews):
// each one's value is the dashboard's or the default (#840: .env doesn't set
// them), and saving one takes effect right away, without restarting.

function useSetValue() {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const named = settings(useCommonWords());
  return (key: string, value: Value | null) =>
    change(async () => {
      if (Number.isNaN(value)) throw new Error('Tiene que ser un número entero.');
      const { setting } = (await ok(client.api.settings.values.$post({ json: { key, value } }))) as { setting: Setting };
      queryClient.setQueryData<Page>(['settings'], (d) => d && { ...d, valores: d.valores.map((s) => (s.key === key ? setting : s)) });
      // The snapshot says whether the dashboard has Métricas.
      if (key === 'metrics.enabled') void refresh();
      // The accounts say whether the role Pedidos can be given.
      if (key === 'requests.inDashboard') void queryClient.invalidateQueries({ queryKey: ['portal-admin'] });
      shell.toast(value === null ? `${named[key]?.[0] ?? key}: vuelve al de por defecto (${word(setting.value)}).` : 'Guardado. Vale desde ahora.');
    });
}

function SettingRow({ s }: { s: Setting }) {
  const save = useSetValue();
  const [label, desc, unit] = settings(useCommonWords())[s.key] ?? [s.key, '', ''];
  const src =
    s.source === 'tablero' ? (
      <>
        <span className="aj-ov">● Cambiado en el tablero</span>
        <span>por defecto {word(s.base)}</span>
        <button data-ajreset={s.key} onClick={() => void save(s.key, null)}>
          Volver al de por defecto
        </button>
      </>
    ) : (
      <span>Por defecto</span>
    );
  const ctl =
    s.type === 'bool' ? (
      <Switch on={s.value as boolean} data-ajkey={s.key} label={label} onToggle={() => void save(s.key, !s.value)} />
    ) : s.type === 'text' ? (
      <input className="aj-in mono" data-ajkey={s.key} defaultValue={String(s.value)} aria-label={label} ref={onCommit((el) => void save(s.key, el.value))} />
    ) : (
      <>
        <input
          className="aj-num"
          type="number"
          min={s.min}
          max={s.max}
          step="1"
          data-ajkey={s.key}
          defaultValue={String(s.value)}
          aria-label={label}
          ref={onCommit((el) => {
            const value = Number(el.value);
            void save(s.key, el.value.trim() === '' || !Number.isFinite(value) ? NaN : value);
          })}
        />
        <span className="aj-unit">{unit}</span>
      </>
    );
  return <Row label={label} desc={desc} ctl={ctl} src={src} />;
}

const settingOf = (d: Page) => (key: string) => {
  const s = d.valores.find((v) => v.key === key);
  return s ? <SettingRow key={key} s={s} /> : null;
};

export function General({ d }: { d: Page }) {
  const row = settingOf(d);
  return (
    <>
      <h1>General</h1>
      <p className="lead">
        El tablero y el portal de pedidos. Un cambio vale al momento, sin reiniciar, y queda en el <SectionLink to="registro">Registro</SectionLink>.
      </p>
      <Sec title="Tablero">
        <Fixed label="Dirección" value={d.dashboard.url || '—'} env="DASHBOARD_URL" />
        {row('dashboard.sessionDays')}
      </Sec>
      <Sec
        title="Portal de pedidos"
        lead={
          <>
            Las cuentas del portal están en <SectionLink to="usuarios">Usuarios</SectionLink>, con el rol Usuario.
          </>
        }
      >
        <Fixed label="Dirección" value={d.portal.url || '—'} env="PORTAL_URL" />
        {row('portal.dailyLimit')}
        {row('portal.atOnceLimit')}
        {row('portal.priorityDailyLimit')}
        {row('portal.sessionDays')}
        {row('portal.remindHours')}
        {row('portal.expireHours')}
      </Sec>
      <Sec title="Runner">
        <Fixed label="Runner" value={d.fixed.runnerId} env="RUNNER_ID" />
        <Fixed label="Cuenta de GitHub del agente" value={d.fixed.githubLogin} env="RONIN_GITHUB_LOGIN" />
      </Sec>
      <Sec title="Tick" lead="Cada tick lee estos valores al empezar: un cambio vale desde el próximo.">
        {row('tick.intervalMinutes')}
        {row('tick.concurrency')}
      </Sec>
      <Sec title="Chat">{row('chat.maxLive')}</Sec>
      <Sec title="Experimental" lead="En prueba: puede cambiar o desaparecer en una versión próxima.">
        {row('metrics.enabled')}
        {row('requests.inDashboard')}
      </Sec>
    </>
  );
}

export function Exploration({ d }: { d: Page }) {
  const row = settingOf(d);
  return (
    <>
      <h1>Exploración</h1>
      <p className="lead">
        La exploración nocturna y <code>/explore</code>. Qué aplicaciones se exploran se elige en cada repositorio, en{' '}
        <SectionLink to="repos">Repositorios</SectionLink>.
      </p>
      <Sec title="Noche">
        {row('explore.timezone')}
        {row('explore.nightWindow')}
        {row('explore.functionsPerNight')}
      </Sec>
    </>
  );
}

export function Previews({ d }: { d: Page }) {
  const row = settingOf(d);
  const w = useCommonWords();
  return (
    <>
      <h1>Previews</h1>
      <p className="lead">
        <code>/preview</code> en {w.change.a} levanta la aplicación en la tailnet.
      </p>
      <Sec title="Previews">
        {row('preview.prepareData')}
        {row('preview.prepareDataAlways')}
        {row('preview.ttlMinutes')}
        {row('preview.maxPerWorkspace')}
        {row('apps.maxUp')}
        <Row
          label="Puertos"
          desc="Lo único que la política de Tailscale le abre a alguien de afuera: se cambian juntos, por eso no se tocan aquí."
          ctl={<span className="aj-ro">{d.fixed.previewPortRange}</span>}
          src={
            <>
              <span className="aj-env">.env</span>
              <code>PREVIEW_PORT_RANGE</code>
              <span>· se cambia en el servidor</span>
            </>
          }
        />
      </Sec>
    </>
  );
}
