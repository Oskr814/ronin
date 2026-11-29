import { dirname, join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { AgentQuotaError } from '@platform/agents/errors.js';
import { explorationTask, type ExistingFindingSummary } from './prompts.js';
import { appDown, appUp, checkoutAgent } from '../product-app/index.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { loginAllUsers } from '../product-app/index.js';
import { loadAppDefinition } from '../product-app/index.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import {
  addFunctions,
  ensureMemoryDir,
  findDuplicate,
  loadMemory,
  nextFindingId,
  recordCoverage,
  saveInventory,
  VIEWPORTS,
  writeFinding,
  type ExplorationMemory,
  type Finding,
  type Inventory,
} from './memory.js';
import { refreshInventory, explorationOutDir } from './inventory.js';
import {
  changedFunctions,
  codeHistory,
  hasFocus,
  newSeed,
  planChosen,
  planRun,
  riskByFunction,
  type ExploreFocus,
  type ExplorationPlan,
  type PlannedFunction,
} from './plan.js';
import { capCandidates, parseFunctionResult, parseVerdicts, renderFindingBody, type Candidate, type TriedTask } from './output.js';
import { host } from '@platform/host/host.js';
import { ensureCleanCheckout, loginIn, mcpServer, originsOf } from './run-browser.js';
import { planFocus } from './run-focus.js';
import { publishImages } from './run-images.js';
import { renderRunFile } from './run-file.js';

export { ensureCleanCheckout, loginIn, mcpServer, originsOf } from './run-browser.js';
export { renderRunFile } from './run-file.js';

// One exploration run end to end — docs/DESIGN.md §11.3–11.6: refresh the
// inventory, plan, bring the app up, explore each planned function in its
// own headless session (with a desktop and a mobile browser), then dedupe,
// evaluate and cap what came back, push the screenshots of what was kept to
// the evidence branch, and write the findings, the coverage and the run file
// into the memory directory. The weekly PR flow (domains/explorations/pr.ts) commits
// the memory directory and opens the PR.

export interface RunOptions {
  appName: string;
  // Checkout the app runs from and whose code the agents read.
  codeDir: string;
  // The memory directory to read and update (docs/exploration/<app> of the
  // weekly branch, or a local one for a dry run).
  memoryDir: string;
  today: string;
  seed?: number;
  maxFunctions?: number;
  // Where to look, when someone said (#376); without it, as at night.
  focus?: ExploreFocus;
  // Push the kept findings' screenshots to the evidence branch (off for a
  // dry run nobody else will see).
  publishEvidence?: boolean;
  // Checked before each function: false stops the run there (a more urgent
  // task arrived, or the night window closed). What was explored is kept.
  shouldContinue?: () => boolean | Promise<boolean>;
}

export interface FunctionOutcome {
  planned: PlannedFunction;
  status: 'explorada' | 'fallo' | 'omitida';
  tareas: TriedTask[];
  error?: string;
}

export interface RunSummary {
  runId: string;
  seed: number;
  plan: ExplorationPlan;
  outcomes: FunctionOutcome[];
  findings: Finding[];
  discarded: Array<{ titulo: string; funcion: string; motivo: string }>;
  runFile: string;
  inventory: { added: string[]; retired: string[]; refreshed: boolean };
  // Candidates the evaluator couldn't see for lack of Claude quota (#382):
  // kept for the app's next run, which evaluates them with its own.
  deferred: Array<{ titulo: string; funcion: string }>;
  focus?: ExploreFocus;
  // A focused run whose request no function fits: why, in the agent's words.
  unfocused?: string;
}

interface PendingCandidate extends Candidate {
  entorno?: boolean;
  functionId: string;
  functionName: string;
  planned: PlannedFunction;
  // The run's that found it: a candidate left for a later run (#382) keeps
  // the seed that reproduces it and the issue it answers.
  seed: number;
  origen?: number | string;
}

// Candidates waiting for the evaluator (#382), one file per app next to the
// runs' output dirs — where their screenshots and patches still are.
const deferredFile = (appName: string) => join(explorationOutDir(), `pending-${appName}.json`);

async function loadDeferred(appName: string): Promise<PendingCandidate[]> {
  const raw = await host()
    .fs.readFile(deferredFile(appName), 'utf8')
    .catch(() => '');
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? (list as PendingCandidate[]) : [];
  } catch {
    log.error(`exploración ${appName}: ${deferredFile(appName)} no se pudo leer, se ignora`);
    return [];
  }
}

async function saveDeferred(appName: string, list: PendingCandidate[]): Promise<void> {
  if (list.length === 0) await host().fs.rm(deferredFile(appName), { force: true });
  else await host().fs.writeFile(deferredFile(appName), JSON.stringify(list, null, 1));
}

const NO_QUOTA = 'sin cuota de Claude';

function summarizeExisting(memory: ExplorationMemory): ExistingFindingSummary[] {
  return memory.findings.map((f) => ({
    id: f.id,
    funcion: f.funcion,
    titulo: f.titulo,
    estado: f.estado,
    huella: f.huella,
    ...(f.motivo ? { motivo: f.motivo } : {}),
  }));
}

function runFileName(dir: string, runId: string): string {
  return join(dir, 'runs', `${runId}.md`);
}

export async function runExploration(opts: RunOptions): Promise<RunSummary> {
  const { appName, codeDir, memoryDir, today } = opts;
  const app = await loadAppDefinition(codeDir, appName);
  await ensureMemoryDir(memoryDir);
  let memory = await loadMemory(memoryDir);

  const refreshed = await refreshInventory({ appName, app, codeDir, memory, today });
  let inventory: Inventory = refreshed.inventory;
  memory = { ...memory, inventory };

  const seed = opts.seed ?? newSeed();
  const roles = app.users.map((u) => u.role);
  const maxFunctions = opts.maxFunctions ?? config.exploreFunctionsPerRun;
  const focus = hasFocus(opts.focus) ? opts.focus : undefined;
  const runId = `${today}-${seed}`;
  const outRoot = join(explorationOutDir(), runId);
  await host().fs.rm(outRoot, { recursive: true, force: true });
  await host().fs.mkdir(outRoot, { recursive: true });
  let plan: ExplorationPlan;
  let unfocused: string | undefined;
  if (focus?.text?.trim()) {
    const focused = await planFocus({ appName, app, codeDir, memory, inventory, focus, roles, max: maxFunctions, seed, outRoot });
    plan = focused.plan;
    unfocused = focused.motivo;
    if (focused.added.length > 0) inventory = addFunctions(inventory, focused.added);
    refreshed.added.push(...focused.added.map((f) => f.id));
  } else if (focus?.functions?.length) {
    plan = planChosen({ inventory, functions: focus.functions, roles, seed });
  } else {
    const history = await codeHistory(codeDir);
    plan = planRun({
      inventory,
      changed: await changedFunctions(history.dir, inventory, history.rev),
      risk: await riskByFunction(history.dir, inventory, history.rev),
      roles,
      maxFunctions,
      seed,
    });
  }
  memory = { ...memory, inventory };
  log.info(`exploración ${appName}: corrida ${runId}, ${plan.functions.map((p) => `${p.functionId} (${p.charter})`).join(', ')}`);

  const outcomes: FunctionOutcome[] = [];
  // Those an earlier run left for lack of quota go to the evaluator with this run's.
  const carried = await loadDeferred(appName);
  if (carried.length > 0) log.info(`exploración ${appName}: ${carried.length} candidato(s) de una corrida anterior esperan al evaluador`);
  const pending: PendingCandidate[] = [];
  // Out of Claude quota: no more functions this run, nor the evaluator.
  let limited = false;
  const discarded: RunSummary['discarded'] = [];
  const existing = summarizeExisting(memory);

  const as: AgentUser | null = plan.functions.length > 0 ? await checkoutAgent(codeDir) : null;
  // A focus no function fits: nothing to bring the app up for.
  const session = plan.functions.length > 0 ? await appUp(codeDir, appName, as ? { as } : {}) : null;
  if (session)
    try {
      const authStates = await loginAllUsers(session);
      const origins = originsOf(session.baseUrl, session.ctx.ports, session.ctx.port);
      for (const planned of plan.functions) {
        if (limited || (opts.shouldContinue && !(await opts.shouldContinue()))) {
          outcomes.push({ planned, status: 'omitida', tareas: [] });
          continue;
        }
        const fn = inventory.funciones.find((f) => f.id === planned.functionId)!;
        const fnOut = join(outRoot, fn.id);
        await host().fs.mkdir(join(fnOut, 'despues'), { recursive: true });
        await host().fs.mkdir(join(fnOut, 'patches'), { recursive: true });
        const mcpConfigPath = join(fnOut, 'mcp.json');
        const login = await loginIn(fnOut, authStates[planned.role], planned.role);
        await host().fs.writeFile(
          mcpConfigPath,
          JSON.stringify(
            {
              mcpServers: {
                desktop: mcpServer(app, 'desktop', login, join(fnOut, 'desktop'), origins),
                mobile: mcpServer(app, 'mobile', login, join(fnOut, 'mobile'), origins),
              },
            },
            null,
            2,
          ),
        );
        const outputPath = join(fnOut, 'result.json');
        try {
          await runAgentTask(
            explorationTask({
              type: 'explore-function',
              appName,
              appPath: app.path,
              checkoutDir: codeDir,
              outDir: fnOut,
              outputPath,
              mcpConfigPath,
              baseUrl: session.baseUrl,
              homePath: app.homePath ?? '/',
              fn: { id: fn.id, nombre: fn.nombre, rutas: fn.rutas, ...(fn.notas ? { notas: fn.notas } : {}) },
              charter: planned.charter,
              ...(focus?.text?.trim() && planned.encargo ? { focus: { request: focus.text.trim(), encargo: planned.encargo } } : {}),
              role: planned.role,
              roleNotes: app.users.find((u) => u.role === planned.role)?.notes,
              seed,
              knowledge: memory.knowledge,
              existing,
              maxIdeas: config.exploreIdeasPerRun,
            }),
          );
          const { result, dropped } = parseFunctionResult(await host().fs.readFile(outputPath, 'utf8'), fn.id, fnOut);
          for (const d of dropped) discarded.push({ titulo: d, funcion: fn.id, motivo: 'no cumple el contrato' });
          pending.push(
            ...result.candidatos.map((c) => ({
              ...c,
              functionId: fn.id,
              functionName: fn.nombre,
              planned,
              seed,
              ...(focus?.issue ? { origen: focus.issue } : {}),
            })),
          );
          outcomes.push({ planned, status: 'explorada', tareas: result.tareas });
        } catch (error) {
          limited = error instanceof AgentQuotaError;
          log.error(`exploración ${appName}: ${fn.id} falló${limited ? ', sin cuota de Claude: no arranco más funciones' : ''}`, error);
          outcomes.push({ planned, status: 'fallo', tareas: [], error: limited ? NO_QUOTA : (error as Error).message.slice(0, 300) });
        } finally {
          await ensureCleanCheckout(codeDir, app.path).catch((error) => log.error('exploración: no se pudo limpiar el checkout', error));
        }
      }
    } finally {
      await appDown(codeDir);
    }

  // Repeats of what the memory already has (rejected included), and of each
  // other within this run, never reach the evaluator.
  const fresh: PendingCandidate[] = [];
  for (const c of [...carried, ...pending]) {
    const repeat = findDuplicate({ funcion: c.functionId, huella: c.huella }, [
      ...memory.findings,
      ...fresh.map((f, i) => ({ id: `candidato ${i}`, funcion: f.functionId, huella: f.huella })),
    ]);
    if (repeat) discarded.push({ titulo: c.titulo, funcion: c.functionId, motivo: `repite ${repeat}` });
    else fresh.push(c);
  }

  let kept: PendingCandidate[] = [];
  let deferred: PendingCandidate[] = [];
  if (fresh.length > 0 && limited) {
    deferred = fresh;
  } else if (fresh.length > 0) {
    const candidatesPath = join(outRoot, 'candidates.json');
    // In a directory of its own: the evaluator writes only there (sealed).
    const verdictsPath = join(outRoot, 'evaluate', 'verdicts.json');
    await host().fs.mkdir(dirname(verdictsPath), { recursive: true });
    await host().fs.writeFile(
      candidatesPath,
      JSON.stringify(
        fresh.map(({ planned, ...c }, index) => ({
          index,
          funcion: c.functionId,
          nombreFuncion: c.functionName,
          charter: planned.charter,
          rol: planned.role,
          ...c,
        })),
        null,
        2,
      ),
    );
    try {
      await runAgentTask(
        explorationTask({
          type: 'explore-evaluate',
          appName,
          checkoutDir: codeDir,
          candidatesPath,
          outputPath: verdictsPath,
          knowledge: memory.knowledge,
          existing,
        }),
      );
      const verdicts = parseVerdicts(await host().fs.readFile(verdictsPath, 'utf8'), fresh.length);
      for (const v of verdicts) {
        const c = fresh[v.index];
        if (v.veredicto === 'mantener')
          kept.push({ ...c, ...(v.gravedad && c.tipo === 'hallazgo' ? { gravedad: v.gravedad } : {}), ...(v.entorno ? { entorno: true } : {}) });
        else discarded.push({ titulo: c.titulo, funcion: c.functionId, motivo: `evaluador: ${v.motivo}` });
      }
    } catch (error) {
      // Without the evaluator nothing is published: it is the gate. For
      // lack of quota, what it didn't see waits for the next run.
      if (error instanceof AgentQuotaError) {
        log.error(`exploración ${appName}: el evaluador se quedó sin cuota de Claude, los candidatos esperan a la próxima corrida`, error);
        deferred = fresh;
      } else {
        log.error(`exploración ${appName}: el evaluador falló, no se publica nada de esta corrida`, error);
        for (const c of fresh) discarded.push({ titulo: c.titulo, funcion: c.functionId, motivo: 'el evaluador falló' });
      }
    }
  }
  await saveDeferred(appName, deferred);
  if (deferred.length > 0) log.info(`exploración ${appName}: ${deferred.length} candidato(s) esperan al evaluador de la próxima corrida`);

  const capped = capCandidates(kept, config.exploreFindingsPerRun, config.exploreIdeasPerRun);
  for (const c of capped.cut) discarded.push({ titulo: c.titulo, funcion: c.functionId, motivo: 'fuera del tope de la corrida' });
  kept = capped.kept;

  const ids: string[] = [];
  for (const _ of kept) ids.push(nextFindingId([...memory.findings, ...ids.map((id) => ({ id }))]));
  const images = await publishImages({
    appName,
    app,
    codeDir,
    runId,
    outRoot,
    items: kept.map((c, i) => ({ id: ids[i], candidate: c })),
    publish: opts.publishEvidence ?? config.explorePublishEvidence,
  });

  const findings: Finding[] = [];
  for (const [i, c] of kept.entries()) {
    const id = ids[i];
    const patch = c.parche
      ? await host()
          .fs.readFile(c.parche, 'utf8')
          .catch(() => undefined)
      : undefined;
    const finding: Finding = {
      id,
      tipo: c.tipo,
      titulo: c.titulo,
      funcion: c.functionId,
      senal: c.senal,
      gravedad: c.gravedad,
      charter: c.planned.charter,
      viewport: c.viewport,
      rol: c.planned.role,
      semilla: c.seed ?? seed,
      fecha: today,
      estado: 'propuesto',
      huella: c.huella,
      ...(c.origen ? { origen: c.origen } : {}),
      ...(c.entorno ? { entorno: true } : {}),
      body: renderFindingBody(c, { functionName: c.functionName, ...(patch ? { patch } : {}), ...images.get(id) }),
    };
    await writeFinding(memoryDir, finding);
    findings.push(finding);
  }

  for (const outcome of outcomes.filter((o) => o.status === 'explorada')) {
    inventory = recordCoverage(
      inventory,
      outcome.planned.functionId,
      VIEWPORTS.map((viewport) => ({ viewport, charter: outcome.planned.charter })),
      today,
      findings.filter((f) => f.funcion === outcome.planned.functionId).map((f) => f.id),
    );
  }
  await saveInventory(memoryDir, inventory);

  const runFile = runFileName(memoryDir, runId);
  const summary: RunSummary = {
    runId,
    seed,
    plan,
    outcomes,
    findings,
    discarded,
    runFile,
    deferred: deferred.map((c) => ({ titulo: c.titulo, funcion: c.functionId })),
    inventory: { added: refreshed.added, retired: refreshed.retired, refreshed: refreshed.refreshed },
    ...(focus ? { focus } : {}),
    ...(unfocused ? { unfocused } : {}),
  };
  await host().fs.writeFile(runFile, renderRunFile(appName, summary, inventory));
  return summary;
}
