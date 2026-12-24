import { useState, type ReactNode } from 'react';
import type { AgentModel, AgentModels, ModelsPage } from '@apps/dashboard/src/pages/settings/model.js';
import type { LevelMap } from '@apps/dashboard/src/lib/levels.js';
import { modelGroups, modelUse, type ModelGroup, type ModelUse, type Show } from './gateway-models.js';

// The picker of a gateway's models (#1353): by provider, with a search and
// a box for the whole group. One a level runs with can't be unmarked: it
// says where it's used, with the way to change it.

const goTo = (account: string, level: string) => {
  const select = document.querySelector<HTMLSelectElement>(`[data-ajlevelof="${account}.${level}"]`);
  select?.scrollIntoView({ block: 'center' });
  select?.focus({ preventScroll: true });
};

function Line({
  model,
  on,
  fresh,
  use,
  onToggle,
  onChange,
}: {
  model: AgentModel;
  on: boolean;
  fresh: boolean;
  use: ModelUse | null;
  onToggle: () => void;
  onChange: () => void;
}) {
  const name = (
    <>
      <span className="mono">{model.value}</span>
      {fresh ? <span className="gwm-new">Nuevo</span> : null}
    </>
  );
  if (on && use)
    return (
      <div className="gwm-m used">
        <input type="checkbox" checked disabled aria-label={model.value} data-gwmodel={model.value} />
        <span>
          {name}
          <small>
            En uso: {use.text}.{' '}
            <button type="button" onClick={onChange}>
              Cambiarlo
            </button>
          </small>
        </span>
      </div>
    );

  return (
    <label className="gwm-m">
      <input type="checkbox" checked={on} onChange={onToggle} aria-label={model.value} data-gwmodel={model.value} />
      <span>{name}</span>
    </label>
  );
}

function GroupHead({ group, on, open, onToggle, onFold }: { group: ModelGroup; on: number; open: boolean; onToggle: () => void; onFold: () => void }) {
  const total = group.all.length;
  const part = group.seen.length < total ? ` (los ${group.seen.length} que se ven)` : '';

  return (
    <div className="gwm-h">
      <label title={`Marcar o desmarcar ${group.name}${part}`}>
        <input
          type="checkbox"
          checked={on === total}
          ref={(el) => {
            if (el) el.indeterminate = on > 0 && on < total;
          }}
          onChange={onToggle}
          aria-label={`Todos los de ${group.name}${part}`}
          data-gwgroup={group.provider}
        />
      </label>
      <button type="button" aria-expanded={open} onClick={onFold}>
        <b>{group.name}</b>
        <span className="n">
          {on} de {total}
        </span>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
    </div>
  );
}

export function GatewayModels({
  list,
  levels,
  exceptions,
  picked,
  onPick,
  head,
  start = 'all',
  error,
  actions,
}: {
  list: AgentModels;
  levels: LevelMap;
  exceptions: ModelsPage['exceptions'];
  picked: ReadonlySet<string>;
  onPick: (next: Set<string>) => void;
  head: ReactNode;
  start?: Show;
  error: string | null;
  actions: ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<Show>(start);
  // What was picked when the filter was set: one unmarked under «Elegidos» stays in sight.
  const [shown, setShown] = useState<ReadonlySet<string>>(picked);
  // The groups with something picked start open; with nothing picked, the first.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const all = modelGroups(list.models, list.integration, '', () => true);
    const some = all.filter((g) => g.all.some((m) => picked.has(m.value)));

    return new Set((some.length === all.length && !list.chosen ? [] : some.length ? some : all.slice(0, 1)).map((g) => g.provider));
  });
  const fresh = new Set(list.fresh ?? []);
  const passes = (m: AgentModel) => show === 'all' || (show === 'new' ? fresh.has(m.value) : shown.has(m.value) || picked.has(m.value));
  const groups = modelGroups(list.models, list.integration, search, passes);
  const whereUsed = (value: string) => modelUse(value, list.integration, levels, exceptions);

  const toggle = (values: string[], on: boolean) => {
    const next = new Set(picked);
    for (const value of values)
      if (on) next.add(value);
      else if (!whereUsed(value)) next.delete(value);
    onPick(next);
  };
  // Marks what's missing of the ones in sight; with all of them marked, unmarks them.
  const toggleGroup = (group: ModelGroup) => {
    const values = group.seen.map((m) => m.value);
    toggle(
      values,
      values.some((v) => !picked.has(v)),
    );
    setOpen(new Set([...open, group.provider]));
  };
  const fold = (provider: string) => {
    const next = new Set(open);
    if (!next.delete(provider)) next.add(provider);
    setOpen(next);
  };
  const filters: Array<[Show, string]> = [['all', 'Todos'], ['on', 'Elegidos'], ...(fresh.size ? [['new', 'Nuevos'] as [Show, string]] : [])];
  const n = picked.size;

  return (
    <div className="gwm" data-gwmodels>
      {head}
      <div className="gwm-find">
        <input
          className="aj-in"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Nombre o proveedor"
          aria-label="Buscar un modelo"
        />
        <span className="seg" role="group" aria-label="Cuáles se ven">
          {filters.map(([key, text]) => (
            <button
              key={key}
              type="button"
              aria-pressed={show === key}
              onClick={() => {
                setShow(key);
                setShown(picked);
              }}
            >
              {text}
            </button>
          ))}
        </span>
      </div>
      <div className="gwm-l">
        {groups.map((group) => {
          const unfolded = Boolean(search.trim()) || show !== 'all' || open.has(group.provider);

          return (
            <div key={group.provider} className="gwm-g">
              <GroupHead
                group={group}
                on={group.all.filter((m) => picked.has(m.value)).length}
                open={unfolded}
                onToggle={() => toggleGroup(group)}
                onFold={() => fold(group.provider)}
              />
              {unfolded
                ? group.seen.map((m) => (
                    <Line
                      key={m.value}
                      model={m}
                      on={picked.has(m.value)}
                      fresh={fresh.has(m.value)}
                      use={whereUsed(m.value)}
                      onToggle={() => toggle([m.value], !picked.has(m.value))}
                      onChange={() => goTo(list.account, whereUsed(m.value)!.level)}
                    />
                  ))
                : null}
            </div>
          );
        })}
        {groups.length ? null : <p className="gwm-none">Ningún modelo coincide.</p>}
      </div>
      {error ? (
        <div className="conn-err" role="alert">
          {error}
        </div>
      ) : null}
      <div className="gwm-foot">
        <span className={n ? 'tot' : 'tot bad'} role="status">
          {n ? `${n} de ${list.models.length} elegidos` : 'Elige al menos uno'}
        </span>
        {actions}
      </div>
    </div>
  );
}
