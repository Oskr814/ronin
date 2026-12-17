import { TIER_NAME } from './tiers.js';
import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { typeName } from '@apps/dashboard/src/lib/runs.js';
import { Fixed, onCommit, Row, Sec, SectionLink, Switch, useChange } from './parts.js';
import { settings, word, type AgentModel, type Page, type Setting, type Task, type Value } from './model.js';
import { EffortSelect, ModelSelect, modelName, staleModels } from './components/Models/ModelSelect.js';

// The sections made of settings (General, Exploración, Previews, and the
// task types' models in Integraciones):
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
        {row('portal.priorityDailyLimit')}
        {row('portal.sessionDays')}
        {row('portal.remindHours')}
        {row('portal.expireHours')}
      </Sec>
      <Sec title="Runner">
        <Fixed label="Runner" value={d.fixed.runnerId} env="RUNNER_ID" />
        <Fixed label="Cuenta de GitHub de ronin" value={d.fixed.githubLogin} env="RONIN_GITHUB_LOGIN" />
      </Sec>
      <Sec title="Tick" lead="Cada tick lee estos valores al empezar: un cambio vale desde el próximo.">
        {row('tick.intervalMinutes')}
        {row('tick.concurrency')}
      </Sec>
      <Sec title="Chat con ronin">{row('chat.maxLive')}</Sec>
    </>
  );
}

function TaskRow({ t, models }: { t: Task; models: AgentModel[] | null | undefined }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const fallback = (def: string | null, name = def) => (def ? `${name} (por defecto)` : `Nivel ${TIER_NAME[t.tier].toLowerCase()}`);
  const save = (field: 'model' | 'effort') => (value: string | null) =>
    change(async () => {
      const { tareas } = (await ok(client.api.settings.tasks.$post({ json: { task: t.task, [field]: value } }))) as { tareas: Task[] };
      queryClient.setQueryData<Page>(['settings'], (p) => p && { ...p, tareas });
      shell.toast('Guardado. Vale desde la próxima corrida.');
    });
  return (
    <tr>
      <td>
        {typeName(t.task)}
        <small className="mono">{t.task}</small>
      </td>
      <td>{TIER_NAME[t.tier]}</td>
      <td>
        <ModelSelect
          models={models}
          value={t.model}
          empty={fallback(t.defaultModel, t.defaultModel ? modelName(models, t.defaultModel) : null)}
          label={`Modelo de ${t.task}`}
          onChange={(value) => void save('model')(value)}
          data-ajtask={t.task}
          data-f="model"
        />
      </td>
      <td>
        <EffortSelect
          models={models}
          model={t.model || t.defaultModel || ''}
          value={t.effort}
          empty={fallback(t.defaultEffort)}
          label={`Esfuerzo de ${t.task}`}
          onChange={(value) => void save('effort')(value)}
          data-ajtask={t.task}
          data-f="effort"
        />
      </td>
    </tr>
  );
}

// The task types' own models, in Integraciones → Claude (#501; it was the
// section Agentes). Each run reads them when it starts. The model of each
// level is the workspace's (Ajustes → Workspaces). `models`: the account's
// (#1019), what the selectors offer; without them, ronin's names.
export function AgentModels({ d, models }: { d: Page; models?: AgentModel[] | null }) {
  const stale = staleModels(
    models,
    d.tareas.map((t) => t.model),
  );
  return (
    <>
      <details className="aj-sec aj-adv" open={stale.length > 0 || undefined}>
        <summary>
          <h2>Avanzado: por tipo de tarea</h2>
        </summary>
        <p className="aj-d">
          Cada tarea corre con el modelo de su nivel, que elige cada workspace en <SectionLink to="workspaces">Workspaces</SectionLink>. Aquí se le puede dar
          uno propio, que gana sobre su nivel. Un repositorio puede tener los suyos en <SectionLink to="repos">Repositorios</SectionLink>.
        </p>
        {stale.length ? (
          <div className="int-missing" role="status">
            Un tipo de tarea tiene un modelo que ya no está en la cuenta, según Claude: {stale.join(', ')}. Elige otro.
          </div>
        ) : null}
        <div className="aj-card">
          <table className="aj-tbl aj-tasks">
            <thead>
              <tr>
                <th>Tarea</th>
                <th>Nivel</th>
                <th>Modelo</th>
                <th>Esfuerzo</th>
              </tr>
            </thead>
            <tbody>
              {d.tareas.map((t) => (
                <TaskRow key={t.task} t={t} models={models} />
              ))}
            </tbody>
          </table>
        </div>
      </details>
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
