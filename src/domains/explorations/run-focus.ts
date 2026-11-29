import { dirname, join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';
import type { AppDefinition } from '../product-app/index.js';
import { explorationTask } from './prompts.js';
import type { ExplorationMemory, Inventory } from './memory.js';
import { parseFocusPlan, type ExploreFocus } from './plan.js';

// The plan of a run with a request in words (#376): the explore-focus agent
// reads it with the functions to choose among (the ones picked by hand, or
// the whole inventory) and says which ones it is about and what to look at
// in each. An empty choice is a valid answer: the run then explores nothing
// and says why.
export async function planFocus(opts: {
  appName: string;
  app: AppDefinition;
  codeDir: string;
  memory: ExplorationMemory;
  inventory: Inventory;
  focus: ExploreFocus;
  roles: string[];
  max: number;
  seed: number;
  outRoot: string;
}) {
  const live = opts.inventory.funciones.filter((f) => !f.retirada && f.prioridad !== 'excluida');
  const picked = opts.focus.functions?.length ? live.filter((f) => opts.focus.functions!.includes(f.id)) : live;
  const allowNew = !opts.focus.functions?.length;
  const max = opts.focus.functions?.length ? picked.length : opts.max;
  // A directory of its own: the agent writes only there (sealed, #257).
  const outputPath = join(opts.outRoot, 'focus', 'focus.json');
  await host().fs.mkdir(dirname(outputPath), { recursive: true });
  await runAgentTask(
    explorationTask({
      type: 'explore-focus',
      appName: opts.appName,
      appPath: opts.app.path,
      checkoutDir: opts.codeDir,
      outputPath,
      request: opts.focus.text!.trim(),
      functions: picked.map((f) => ({ id: f.id, nombre: f.nombre, rutas: f.rutas, roles: f.roles })),
      allowNew,
      roles: opts.roles,
      max,
      knowledge: opts.memory.knowledge,
    }),
  );
  let raw: string;
  try {
    raw = await host().fs.readFile(outputPath, 'utf8');
  } catch {
    throw new Error(`explore-focus no escribió ${outputPath}`);
  }
  const parsed = parseFocusPlan(raw, { inventory: opts.inventory, pool: picked.map((f) => f.id), allowNew, roles: opts.roles, max, seed: opts.seed });
  for (const d of parsed.dropped) log.info(`exploración ${opts.appName}: el foco nombró algo que no se explora (${d})`);
  return { ...parsed, motivo: parsed.plan.functions.length === 0 ? (parsed.motivo ?? 'ninguna función de la aplicación encaja con el pedido') : undefined };
}
