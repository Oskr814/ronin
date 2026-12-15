import { TEST_STEPS_TITLE } from '@platform/agents/prompts.js';

// The data script of a PR (#898, part 5b): the agent that wrote the code
// leaves, in «Cómo probar», the SQL that inserts what its «Datos» ask for
// on top of the base seed, headed by where it runs:
//
//   ```sql
//   -- servicio: db
//   -- comando: psql -v ON_ERROR_STOP=1 -U app -d app
//   BEGIN; … COMMIT;
//   ```
//
// The preview runs it as is, without an agent; the agent only steps in
// when there's none, or it fails (data.ts).

export interface DataScript {
  service: string;
  command: string;
  sql: string;
  // The «Datos» of «Cómo probar», one line each: what the script leaves ready.
  data: string[];
}

// Only an SQL client, with plain arguments: what runs comes from a PR's
// description, in the app's container, so no shell in it.
const CLIENT = /^(psql|mysql|mariadb|sqlite3)(\s+[\w@./:=,-]+)*$/;
const SERVICE = /^[\w.-]+$/;

export function validScriptCommand(command: string): boolean {
  return CLIENT.test(command.trim());
}

// «Cómo probar» of a PR's description: what's inside its <details>.
function testSteps(body: string): string | null {
  const start = body.search(new RegExp(`<summary>\\s*${TEST_STEPS_TITLE}\\s*</summary>`));
  if (start < 0) return null;

  const end = body.indexOf('</details>', start);
  return body.slice(start, end < 0 ? undefined : end);
}

export function dataScriptOf(body: string): DataScript | null {
  const steps = testSteps(body);
  const block = steps?.match(/```sql[^\n]*\n([\s\S]*?)```/);
  if (!steps || !block) return null;

  const sql = block[1];
  const service = sql.match(/^--\s*servicio:\s*(\S+)\s*$/m)?.[1];
  const command = sql.match(/^--\s*comando:\s*(.+?)\s*$/m)?.[1];
  if (!service || !command || !SERVICE.test(service) || !validScriptCommand(command)) return null;

  const data = datosOf(steps)
    .split('\n')
    .map((l) => l.match(/^\s*[-*]\s+(.+)$/)?.[1]?.trim())
    .filter((l): l is string => Boolean(l));

  return { service, command: command.trim(), sql, data };
}

// What «Datos» of «Cómo probar» says, up to the next bold heading.
const datosOf = (steps: string) => steps.match(/\*\*Datos:\*\*([\s\S]*?)(\n\s*\*\*|$)/)?.[1] ?? '';

// How the agent that writes the code says nothing beyond the base seed is
// needed ("Los del seed base.", platform/agents/prompts.ts), and the ways a
// person says the same. All of «Datos» has to say it: «Los del seed base y
// un pedido vencido» asks for more.
const SEED_ONLY = [
  /^(solo |nada mas que )?(con )?(los|las|lo) (del|de los) seeds? base( alcanzan| bastan| alcanza| basta)?$/,
  /^(solo |con )?(los |las )?(usuarios|datos|registros) (del|de los) seeds?( base)?$/,
  /^(solo )?(el |los )?seeds? base$/,
  /^(nada|ninguno|ninguna|no hacen falta|no hace falta|no se necesitan)( datos)?( mas)?$/,
];

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/[.,;:!_*`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Whether the PR is tried with the base seed as is: its «Cómo probar» has
// no «Datos», or they say the base seed is enough. A PR without «Cómo
// probar» (an old one, or a person's) says nothing: its data is deduced
// from the diff, by the agent.
export function seedIsEnough(body: string): boolean {
  const steps = testSteps(body);
  if (!steps) return false;

  const datos = plain(datosOf(steps));

  return datos === '' || SEED_ONLY.some((re) => re.test(datos));
}

// What prepares a new preview's data: nothing, when the base seed is
// enough and nobody asked for more; the PR's script, when it has one; the
// agent (with the seed catalog) otherwise. `always`: the agent even when
// «Cómo probar» asks for nothing (config.previewPrepareDataAlways).
export type DataPlan = { kind: 'seed' } | { kind: 'script'; script: DataScript } | { kind: 'agent' };

export function dataPlan(body: string, opts: { instruction?: string; always?: boolean } = {}): DataPlan {
  if (opts.instruction?.trim()) return { kind: 'agent' };

  const script = dataScriptOf(body);
  if (script) return { kind: 'script', script };
  if (!opts.always && seedIsEnough(body)) return { kind: 'seed' };

  return { kind: 'agent' };
}
