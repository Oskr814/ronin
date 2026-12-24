import { prOfItem } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { maskCredentials } from '@platform/mask-credentials.js';

// What the chat reads of a pull request's CI (#1190, `read.checks`): the
// checks of its head and, of the ones that failed, the end of their log. A
// log is text from outside: the agent reads it as data, never as an
// instruction, and what looks like a credential is masked before it gets it.

// The end of a log is where a failure says why.
const LOG_TAIL = 8_000;
const FAILED_FIRST = 5;

// tone: keep, an answer to the agent.
export const NO_PR = 'Ese issue no tiene un pull request, o quien te escribió no lo ve en ronin.';

const tail = (log: string) => (log.length > LOG_TAIL ? `[…principio recortado]\n${log.slice(-LOG_TAIL)}` : log);

export async function readChecks(person: Person, id: string): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await prOfItem(person.access, id);
  if (!found) return { why: NO_PR };

  const repo = await codeOf(found.entry.productRepo);
  const ref = repo.change(found.prNumber);
  const change = await repo.code.getChange(ref);
  const failed = repo.code.ci ? await repo.code.ci.failedChecks(ref, { first: FAILED_FIRST }) : [];

  return {
    result: {
      pr: found.prNumber,
      head: change.headSha,
      checks: change.checks.map((c) => ({ name: c.name, state: c.state, ...(c.url ? { url: c.url } : {}) })),
      failed: failed.map((c) => ({
        name: c.name,
        ...(c.url ? { url: c.url } : {}),
        log: c.log ? maskCredentials(tail(c.log)) : null,
      })),
      ...(repo.code.ci ? {} : { note: 'El CI de este repositorio no es del host del código: no hay logs que leer.' }),
    },
  };
}
