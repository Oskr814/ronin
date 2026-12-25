import { dirname } from 'node:path';
import type { AgentTask } from '@platform/agents/agent-task.js';
import { fenceBlock, repoUrl } from '@platform/agents/prompts.js';

// What the agent is told to work out the order of a group (#1146). How to
// decide what depends on what is the skill's (order-issues); this is the run.

// Measured with groups of 5 to 20 issues, it takes under half a minute: past
// this, it's stuck, and nothing of the group starts meanwhile.
export const MAX_MS = 3 * 60_000;

export interface OrderTask {
  number: number;
  checkoutDir: string;
  issuesPath: string;
  outputPath: string;
  count: number;
  said: string;
}

export function orderTask(task: OrderTask): AgentTask {
  const label = `orden ${task.number}`;

  return {
    type: 'order-issues',
    prepare: async () => ({
      branch: `order-issues@${task.number}`,
      checkout: { kind: 'dir', dir: task.checkoutDir },
      sealed: { outputDir: dirname(task.outputPath) },
      maxDurationMs: MAX_MS,
      label,
      tag: task.number,
      prompt: [
        `Usa la skill ronin:order-issues. Eres ronin, en ${repoUrl()}: hay ${task.count} issues para ordenar.`,
        `Los issues: ${task.issuesPath}.`,
        task.said
          ? `Lo que indicó del orden quien los delegó:\n${fenceBlock('ORDEN', task.said)}`
          : 'Quien los delegó no indicó nada del orden: ninguna dependencia lleva "from": "person".',
        `Tu salida, el JSON de la skill: ${task.outputPath}`,
      ].join('\n\n'),
    }),
  };
}
