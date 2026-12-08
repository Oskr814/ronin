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

  const datos = steps.match(/\*\*Datos:\*\*([\s\S]*?)(\n\s*\*\*|$)/)?.[1] ?? '';
  const data = datos
    .split('\n')
    .map((l) => l.match(/^\s*[-*]\s+(.+)$/)?.[1]?.trim())
    .filter((l): l is string => Boolean(l));

  return { service, command: command.trim(), sql, data };
}
