import type { AgentModel, AgentModels } from '@apps/dashboard/src/pages/settings/model.js';

// The selectors of a model and its effort (#1019), with the models an agent
// account has (useAgentModels): the aliases with today's name («opus · Opus
// 5.5»), the older ones apart, and only the efforts of the model chosen.
// Without a list yet (an account never read), ronin's names. A value saved
// that the list no longer has stays in the selector, said as it is; the page
// says it too (StaleModels).

// ronin's names, while there's no list.
export const RONIN_MODELS = ['opus', 'sonnet', 'haiku'] as const;
export const RONIN_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

type Data = { [attr: `data-${string}`]: string };

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

// What a model is called in a selector: its value and today's name, or the name alone when they say the same.
export function modelLabel(m: AgentModel): string {
  if (m.older || plain(m.value) === plain(m.name)) return m.name;

  return `${m.value} · ${m.name}`;
}

const has = (models: AgentModel[] | null | undefined): models is AgentModel[] => Boolean(models?.length);

// The name of a value in the list, or the value itself.
export function modelName(models: AgentModel[] | null | undefined, value: string): string {
  const m = has(models) ? models.find((x) => x.value === value) : undefined;

  return m ? modelLabel(m) : value;
}

// Who serves a model, as a person reads it (#1302).
const PROVIDERS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Google',
  vertex_ai: 'Google',
  mistral: 'Mistral',
  other: 'Otros',
};
export const providerName = (p: string): string => PROVIDERS[p] ?? p.charAt(0).toUpperCase() + p.slice(1);

// A gateway's models (#1302), by who serves them, Anthropic first; null for an account's own.
export function byProvider(models: AgentModel[]): Array<[string, AgentModel[]]> | null {
  if (!models.some((m) => m.provider)) return null;

  const groups = new Map<string, AgentModel[]>();
  for (const m of models) groups.set(m.provider ?? 'other', [...(groups.get(m.provider ?? 'other') ?? []), m]);

  return [...groups].sort(([a], [b]) => (a === 'anthropic' ? -1 : b === 'anthropic' ? 1 : a === 'other' ? 1 : b === 'other' ? -1 : a.localeCompare(b)));
}

// The ones a selector offers: a gateway's picked ones (#1353), or all.
export const offeredModels = (list: AgentModels | null): AgentModel[] | undefined =>
  list?.chosen ? list.models.filter((m) => list.chosen!.includes(m.value)) : list?.models;

// The values saved that the account's list no longer has.
export function staleModels(models: AgentModel[] | null | undefined, values: string[]): string[] {
  if (!has(models)) return [];

  return [...new Set(values.filter((v) => v && !models.some((m) => m.value === v)))];
}

// The efforts a model takes: its own, or, without one chosen, any model's.
// Without a list, `fallback`.
export function effortsOf(models: AgentModel[] | null | undefined, model: string, fallback: readonly string[] = RONIN_EFFORTS): string[] {
  if (!has(models)) return [...fallback];

  const m = models.find((x) => x.value === model);
  if (m) return m.efforts;

  return [...new Set(models.flatMap((x) => x.efforts))];
}

export interface ModelSelectProps {
  // The account's list; null or empty: ronin's names.
  models: AgentModel[] | null | undefined;
  value: string;
  // The empty option: what runs when none is chosen.
  empty: string;
  label: string;
  onChange: (value: string | null) => void;
  // What it offers without a list: ronin's names, by default.
  fallback?: readonly string[];
}

export function ModelSelect({ models, value, empty, label, onChange, fallback = RONIN_MODELS, ...data }: ModelSelectProps & Data) {
  const list = has(models) ? models : null;
  const current = list ? list.filter((m) => !m.older) : [];
  const older = list ? list.filter((m) => m.older) : [];
  const stale = staleModels(list, [value]);
  const groups = list ? byProvider(list) : null;

  return (
    <select className="aj-in" aria-label={label} value={value} onChange={(event) => onChange(event.target.value || null)} {...data}>
      <option value="">{empty}</option>
      {groups
        ? groups.map(([provider, ms]) => (
            <optgroup key={provider} label={providerName(provider)}>
              {ms.map((m) => (
                <option key={m.value} value={m.value}>
                  {modelLabel(m)}
                </option>
              ))}
            </optgroup>
          ))
        : list
          ? current.map((m) => (
              <option key={m.value} value={m.value}>
                {modelLabel(m)}
              </option>
            ))
          : fallback.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
      {!groups && older.length ? (
        <optgroup label="Modelos anteriores">
          {older.map((m) => (
            <option key={m.value} value={m.value}>
              {modelLabel(m)}
            </option>
          ))}
        </optgroup>
      ) : null}
      {!list && value && !fallback.includes(value) ? <option value={value}>{value}</option> : null}
      {stale.map((v) => (
        <option key={v} value={v}>
          {v} (ya no está en la cuenta)
        </option>
      ))}
    </select>
  );
}

export interface EffortSelectProps {
  models: AgentModel[] | null | undefined;
  // The model it goes with: the one chosen, or the one that runs without; '' when that isn't known.
  model: string;
  value: string;
  empty: string;
  label: string;
  onChange: (value: string | null) => void;
  // What it offers without a list: ronin's efforts, by default.
  fallback?: readonly string[];
}

export function EffortSelect({ models, model, value, empty, label, onChange, fallback, ...data }: EffortSelectProps & Data) {
  const efforts = effortsOf(models, model, fallback);
  const off = value && !efforts.includes(value);

  return (
    <select
      className="aj-in"
      aria-label={label}
      value={value}
      disabled={!efforts.length && !value}
      onChange={(event) => onChange(event.target.value || null)}
      {...data}
    >
      <option value="">{efforts.length || value ? empty : 'Sin esfuerzo'}</option>
      {efforts.map((e) => (
        <option key={e} value={e}>
          {e}
        </option>
      ))}
      {off ? <option value={value}>{value} (el modelo no lo acepta)</option> : null}
    </select>
  );
}
