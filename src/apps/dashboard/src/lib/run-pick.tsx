import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import { AGENT_NAME, LEVEL_NAME, LEVELS, levelModelText, type Level, type LevelModel } from '@apps/dashboard/src/lib/levels.js';

// What Delegar a ronin runs the work with (#1137): by default, the
// workspace's agent and level; or another level of one of its agents, or a
// model of their accounts outside the levels, at the model's own effort.
// Every run of the work goes with it: its plan, its parts, their reviews.
// In the item's Acciones (`item`) and in Nuevo issue, before it exists (only `repo`).

export type PickedRun = { agent: string; level: Level } | { agent: string; model: string };

interface RunAgentChoice {
  id: string;
  integration: string;
  account: string;
  default: boolean;
  levels: Record<Level, LevelModel | null>;
  others: Array<{ value: string; name: string }>;
}

// A choice in the selector: `<agent>|<level>` or `<agent>*<model>`; '' the default.
const parse = (value: string): PickedRun | null => {
  const level = value.match(/^([^|*]+)\|(.+)$/);
  if (level) return { agent: level[1], level: level[2] as Level };

  const model = value.match(/^([^|*]+)\*(.+)$/);

  return model ? { agent: model[1], model: model[2] } : null;
};

type RunChoices = { level: Level; agents: RunAgentChoice[] };

const choicesOf = async (item: string | undefined, repo: string): Promise<RunChoices> => {
  if (item) return (await ok(client.api.items[':id']['run-choices'].$get({ param: itemParam(item), query: { repo } }))) as RunChoices;

  const [owner, name] = repo.split('/');

  return (await ok(client.api.repos[':owner'][':name']['run-choices'].$get({ param: { owner: owner!, name: name! } }))) as RunChoices;
};

export function RunPick({ item, repo, onPick }: { item?: string; repo: string; onPick: (run: PickedRun | null) => void }) {
  const { data } = useQuery({ queryKey: ['run-choices', item ?? '', repo], queryFn: () => choicesOf(item, repo), staleTime: 60_000 });
  const [value, setValue] = useState('');
  const picked = parse(value);

  useEffect(() => onPick(picked), [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const agents = data?.agents ?? [];
  if (!data || !agents.length) return null;

  const named = (a: RunAgentChoice) =>
    agents.filter((x) => x.integration === a.integration).length > 1 ? `${AGENT_NAME[a.integration]} · ${a.account}` : AGENT_NAME[a.integration];
  const byDefault = agents.find((a) => a.default) ?? agents[0];
  const agent = agents.find((a) => a.id === picked?.agent) ?? byDefault;
  const level = picked && 'level' in picked ? picked.level : data.level;
  const line =
    picked && 'model' in picked
      ? `${picked.model}, fuera de los niveles, con el esfuerzo del modelo`
      : `${levelModelText(agent.levels[level])}${agent.levels[level] ? '' : ': el tamaño que trae ronin'}${level === 'ultra' ? ' · gasta mucha cuota' : ''}`;

  return (
    <>
      <label className="field">
        <span>Modelo</span>
        <select id="dlg-run" value={value} onChange={(event) => setValue(event.target.value)}>
          <option value="">
            Por defecto: {LEVEL_NAME[data.level]} · {named(byDefault)}
          </option>
          {agents.map((a) => (
            <optgroup key={a.id} label={named(a)}>
              {LEVELS.map((l) => (
                <option key={l} value={`${a.id}|${l}`}>
                  {LEVEL_NAME[l]}
                </option>
              ))}
            </optgroup>
          ))}
          {agents
            .filter((a) => a.others.length)
            .map((a) => (
              <optgroup key={`${a.id}*`} label={`Otros modelos de ${named(a)}`}>
                {a.others.map((m) => (
                  <option key={m.value} value={`${a.id}*${m.value}`}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            ))}
        </select>
      </label>
      <p className={level === 'ultra' && !(picked && 'model' in picked) ? 'm base-line warn' : 'm base-line'} id="dlg-run-line">
        {line}
      </p>
    </>
  );
}
