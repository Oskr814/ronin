import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { checkoutAgent } from '@domains/runtime/app.js';
import type { AppSession, TemplateContext } from '@domains/runtime/types.js';
import { appStack } from '@domains/runtime/services.js';
import { HELP_FOOTER_MARKER } from '@platform/integrations/contract/change-body.js';
import { TEST_STEPS_TITLE } from '@platform/agents/prompts.js';
import { knowledgeForRun, parseLearned, saveLearned } from '@domains/knowledge/knowledge.js';
import type { KnowledgeForRun } from '@domains/knowledge/types.js';
import { previewTask } from '../prompts.js';
import { parseSeedCatalog, readSeedCatalog, saveSeedCatalog, seedCatalogPath } from '../seed-catalog.js';
import { refreshWorkshop } from '@platform/agents/workshop.js';
import { config } from '@platform/config/config.js';
import { dataPlan, type DataScript } from './script.js';
import { markPrepared, patchPreview } from './state.js';
import { measure } from './timings.js';
import { previewVarsOf } from '@domains/runtime/preview-vars.js';
import type { DataTimings, PreviewData } from '../types.js';

// What preview-data-delta answers: whether the new commits need more data.
export function parseDataDecision(raw: string): { completar: boolean; motivo: string } {
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error(`la respuesta no tiene JSON: ${raw.trim().slice(0, 120)}`);
  const parsed = JSON.parse(json) as { completar?: unknown; motivo?: unknown };
  if (typeof parsed.completar !== 'boolean') throw new Error(`la respuesta no dice si completar: ${json.slice(0, 120)}`);
  return { completar: parsed.completar, motivo: typeof parsed.motivo === 'string' ? parsed.motivo.trim() : '' };
}

// `usar`: when the base seed was already enough, the records to try the PR
// with — nothing was prepared. The agent answers with it as its last
// message, maybe in a code fence.
export function parsePreviewData(raw: string): { preparado: string[]; noPreparado: string[]; base?: string[] } {
  const parsed = answerObject(raw) as { preparado?: unknown; noPreparado?: unknown; usar?: unknown } | undefined;
  if (!parsed) throw new Error(`la respuesta no tiene el JSON de los datos: ${raw.trim().slice(0, 120)}`);
  const base = stringLines(parsed.usar);
  return { preparado: stringLines(parsed.preparado), noPreparado: stringLines(parsed.noPreparado), ...(base.length ? { base } : {}) };
}

// What adjusting the data answers (adjust.ts): what changed, and the data
// as it is now.
export function parseAdjustedData(raw: string): { ajustado: string[]; preparado: string[]; noPreparado: string[] } {
  const { preparado, noPreparado } = parsePreviewData(raw);

  return { ajustado: stringLines(answerObject(raw)?.ajustado), preparado, noPreparado };
}

// What a run learned of the app, on the commit it worked on (#437).
export async function keepLearned(appName: string, raw: string, commit: string): Promise<void> {
  await saveLearned(appName, parseLearned(answerObject(raw)?.bitacora), { commit, use: 'previews' });
}

// The JSON object of an answer: all of it, or from its first { to its last }.
const answerObject = (raw: string) => parseJsonObject(raw) ?? parseJsonObject(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));

const parseJsonObject = (raw: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

// The app's bitácora for a preview's run, when its previews use it (#437):
// the index, and in `dir` the detail.
export async function knowledgeForPreview(appName: string, dir?: string): Promise<{ knowledge?: KnowledgeForRun }> {
  const knowledge = await knowledgeForRun(appName, dir, 'previews');
  return knowledge ? { knowledge } : {};
}

const stringLines = (value: unknown) =>
  Array.isArray(value) ? value.filter((l): l is string => typeof l === 'string' && l.trim() !== '').map((l) => l.trim()) : [];

// A preview agent's own output directory: sealed (#257), it writes only
// there, and ronin takes what it needs from it — the files it keeps go next
// to the app's state — before removing it.
export async function withOutputDir<T>(prNumber: number, kind: string, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = join(activeRepo().worktreeBasePath, 'preview-out', `pr-${prNumber}-${kind}-${Date.now()}`);
  await host().fs.mkdir(dir, { recursive: true });
  try {
    return await run(dir);
  } finally {
    await host()
      .fs.rm(dir, { recursive: true, force: true })
      .catch(() => {});
  }
}

// The app's stack for app.exec. What a container writes in the checkout
// goes back to the agent's user, when the checkout is its own; what comes
// back has none of the values of the preview's variables.
export async function previewStack(dir: string, prNumber: number) {
  return appStack(dir, await checkoutAgent(dir), () => previewVarsOf(prNumber));
}

export function describeServices(ctx: TemplateContext): string {
  const compose = Object.entries(ctx.ports).flatMap(([service, byTarget]) =>
    Object.entries(byTarget).map(([target, port]) => `- ${service}:${target} → http://127.0.0.1:${port}`),
  );
  const named = Object.entries(ctx.port).map(([name, port]) => `- ${name} → http://127.0.0.1:${port}`);
  return [...compose, ...named].join('\n');
}

// What the base seed has, from the catalog for its hash, written now — by
// an agent, before anything else touches the database — when there's none
// yet: that preview takes longer once, and every later one with the same
// seeds starts from it (seed-catalog.ts). Null when it couldn't be written:
// the data is prepared as without a catalog.
async function seedCatalog(prNumber: number, sha: string, session: AppSession): Promise<string | null> {
  try {
    const path = await seedCatalogPath(sha, session.appName, session.app);
    const existing = await readSeedCatalog(path);
    if (existing) {
      log.info(`preview pull request #${prNumber}: catálogo de seeds ${path}`);
      return existing;
    }
    const app = await previewStack(session.dir, prNumber);
    const catalog = await withOutputDir(prNumber, 'catalog', async (out) => {
      const outputPath = join(out, 'seed-catalog.yaml');
      await runAgentTask(
        previewTask({
          type: 'preview-seed-catalog',
          prNumber,
          appName: session.appName,
          appPath: session.app.path,
          checkoutDir: session.dir,
          outputPath,
          baseUrl: session.baseUrl,
          services: describeServices(session.ctx),
          app,
          users: session.app.users,
        }),
      );
      return parseSeedCatalog(await host().fs.readFile(outputPath, 'utf8'));
    });
    await saveSeedCatalog(
      path,
      catalog,
      `${activeRepo().productRepo} · ${session.appName}: lo que traen los seeds base.\nLo escribió ronin en la preview del pull request #${prNumber} (${sha.slice(0, 7)}), ${new Date().toISOString()}.`,
    );
    log.info(`preview pull request #${prNumber}: catálogo de seeds nuevo en ${path}`);
    return catalog;
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo leer ni escribir el catálogo de seeds`, error);
    return null;
  }
}

// The cheat sheet ronin appends to its own PRs says nothing about the data.
export const ownBody = (body: string) => body.split(HELP_FOOTER_MARKER)[0];

// The data of a new preview that needs no agent (dataPlan): «Cómo probar»
// asks for nothing beyond the base seed and nobody asked for more after
// /preview. Null when the PR's script or the agents have to run.
export function seedOnlyData(body: string, instruction?: string): PreviewData | null {
  const plan = dataPlan(ownBody(body), { ...(instruction ? { instruction } : {}), always: config.previewPrepareDataAlways });

  return plan.kind === 'seed' ? { preparado: [], noPreparado: [], seedOnly: true } : null;
}

// What the PR changes against its base, or since the commit `from`.
export async function prDiff(pr: Pick<PreviewChange, 'base' | 'headSha'>, from?: string): Promise<{ mergeBase: string; stat: string }> {
  const git = async (...args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout.trim();
  if (!from) await git('fetch', 'origin', pr.base);
  const mergeBase = from ?? (await git('merge-base', `origin/${pr.base}`, pr.headSha));

  return { mergeBase, stat: await git('diff', '--stat', mergeBase, pr.headSha) };
}

// What a later update builds on (completeData).
export async function saveData(session: AppSession, data: PreviewData): Promise<void> {
  await host().fs.writeFile(join(session.stateDir, 'preview-data.json'), JSON.stringify(data, null, 2));
}

// After the app is up with its base seeds: with the catalog of those seeds,
// an agent reads the PR (its testing steps, its diff) and whatever the
// requester asked for, and leaves the data that exercises the change, or
// says the base seed is already enough — see prompts.ts. Never fails the
// preview: an app without the extra data is still worth handing over.
//
// `since`: the preview already had data and moved to newer commits — the
// agent gets only their diff and what was there, adds what they need, and
// writes to a file of its own so the earlier one stays until it's merged
// (see completeData). `timings`: where it leaves how long its script and
// agents took.
export async function prepareData(opts: {
  prNumber: number;
  pr: Pick<PreviewChange, 'title' | 'body' | 'base' | 'headSha' | 'branch'>;
  session: AppSession;
  instruction?: string;
  since?: { from: string; previous: { preparado: string[]; noPreparado: string[] } };
  timings?: DataTimings;
}): Promise<PreviewData> {
  const { prNumber, pr, session, since } = opts;
  const timings = opts.timings ?? {};
  const dir = session.dir;
  // On an update the database is no longer the base seed's, and the delta
  // already decided the data needs completing.
  const plan = since
    ? null
    : dataPlan(ownBody(pr.body), { ...(opts.instruction ? { instruction: opts.instruction } : {}), always: config.previewPrepareDataAlways });
  if (plan?.kind === 'seed') {
    log.info(`preview pull request #${prNumber}: «${TEST_STEPS_TITLE}» pide solo los seeds base, sin agente`);
    const data: PreviewData = { preparado: [], noPreparado: [], seedOnly: true };
    await saveData(session, data).catch((error) => log.error(`preview pull request #${prNumber}: no se pudieron guardar los datos`, error));

    return data;
  }

  try {
    const about = {
      prNumber,
      checkoutDir: dir,
      title: pr.title,
      body: ownBody(pr.body),
      ...(opts.instruction ? { instruction: opts.instruction } : {}),
      diff: await prDiff(pr, since?.from),
    };
    // No triage first (it said "enough" once in 18 previews, for ~17 s each):
    // the agent that prepares the data says so itself, and prepares nothing.
    // The PR's own data script, when its agent left one (#898, part 5b):
    // run as is, no agent. What the requester asked for on top needs one.
    const script = plan?.kind === 'script' ? plan.script : null;
    const ran = script
      ? await measure(
          () => runDataScript(prNumber, dir, script),
          (ms) => (timings.dataScriptMs = ms),
        )
      : null;
    if (script && ran?.ok) {
      const data = { preparado: script.data.length > 0 ? script.data : [`Lo que pide «${TEST_STEPS_TITLE}»`], noPreparado: [] };
      await saveData(session, data);
      return data;
    }

    const catalog = since
      ? null
      : await measure(
          () => seedCatalog(prNumber, pr.headSha, session),
          (ms) => (timings.seedCatalogMs = ms),
        );
    const app = await previewStack(dir, prNumber);
    const agentStarted = Date.now();
    const raw = await withOutputDir(prNumber, 'data', async (out) =>
      runAgentTask(
        previewTask({
          type: 'prepare-preview-data',
          ...about,
          appName: session.appName,
          appPath: session.app.path,
          outputDir: out,
          ...(catalog ? { catalog } : {}),
          ...(since ? { previous: since.previous } : {}),
          ...(ran && !ran.ok ? { scriptFailure: ran.output } : {}),
          ...(await knowledgeForPreview(session.appName, out)),
          baseUrl: session.baseUrl,
          services: describeServices(session.ctx),
          app,
          users: session.app.users,
        }),
      ),
    );
    timings.dataAgentMs = Date.now() - agentStarted;
    const data = parsePreviewData(raw);
    await keepLearned(session.appName, raw, pr.headSha);
    // What a later update builds on (completeData): the first preparation's
    // as it came; an update's, merged there.
    if (!since) await saveData(session, data);
    return data;
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudieron preparar los datos`, error);
    return { error: (error as Error).message.split('\n')[0].slice(0, 300) };
  } finally {
    // The agent is told never to touch the code, and the dev server is
    // serving it: make sure of it, back to the branch on origin, if no run
    // is working in the workshop (#898). Ignored files (node_modules) stay.
    await refreshWorkshop(dir, pr.branch, `preview #${prNumber}`).catch((error) =>
      log.error(`preview pull request #${prNumber}: no se pudo limpiar el checkout`, error),
    );
  }
}

// Runs the PR's data script in its service, in one go: a transaction, so
// a failure leaves nothing half done. What it printed when it failed, for
// the agent that takes over.
async function runDataScript(prNumber: number, dir: string, script: DataScript): Promise<{ ok: true } | { ok: false; output: string }> {
  try {
    const app = await previewStack(dir, prNumber);
    const { exitCode, output } = await app.exec(script.service, script.command, false, script.sql);
    log.info(`preview pull request #${prNumber}: script de datos del pull request ${exitCode === 0 ? 'corrido' : `falló (${exitCode})`}`);
    return exitCode === 0 ? { ok: true } : { ok: false, output: output.slice(-2_000) };
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo correr el script de datos del pull request`, error);
    return { ok: false, output: (error as Error).message.slice(0, 500) };
  }
}

// After an in-place update, on top of the data an earlier run left: a cheap
// model reads the new commits and decides whether they change what has to
// be tried (preview-data-delta), and only then prepare-preview-data adds
// what they need, on their diff alone. What someone asks of the data is
// never the delta's (#1073): it has no stack, and adjust.ts does. Nothing when the earlier
// preparation left nothing to build on (it failed, or never ran) — a
// /preview brings everything back. Never fails the update.
export async function completeData(opts: {
  prNumber: number;
  pr: Pick<PreviewChange, 'title' | 'body' | 'base' | 'headSha' | 'branch'>;
  session: AppSession;
  from: string;
  instruction?: string;
  timings?: DataTimings;
}): Promise<{ data: PreviewData } | { kept: string } | null> {
  const { prNumber, pr, session, from, instruction } = opts;
  const timings = opts.timings ?? {};
  const dataPath = join(session.stateDir, 'preview-data.json');
  const previous = await host()
    .fs.readFile(dataPath, 'utf8')
    .then(parsePreviewData, () => null);
  if (!previous) return null;
  let decision: { completar: boolean; motivo: string };
  try {
    const { stat } = await prDiff(pr, from);
    const knowledge = await knowledgeForPreview(session.appName);
    const deltaStarted = Date.now();
    decision = parseDataDecision(
      await withOutputDir(prNumber, 'delta', (outputDir) =>
        runAgentTask(
          previewTask({
            type: 'preview-data-delta',
            prNumber,
            checkoutDir: session.dir,
            outputDir,
            title: pr.title,
            body: ownBody(pr.body),
            diff: { from, stat },
            previous,
            ...knowledge,
          }),
        ),
      ),
    );
    timings.dataDeltaMs = Date.now() - deltaStarted;
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo decidir si los commits nuevos necesitan más datos, quedan los que había`, error);
    return null;
  }
  log.info(`preview pull request #${prNumber}: ${decision.completar ? 'completando los datos' : 'los datos siguen sirviendo'} (${decision.motivo})`);
  if (!decision.completar) return { kept: decision.motivo };
  await patchPreview(prNumber, { preparing: true });
  const data = await prepareData({ prNumber, pr, session, since: { from, previous }, timings, ...(instruction ? { instruction } : {}) });
  // What the next update builds on: everything left ready so far, and what
  // is still missing as of now.
  const merged = 'error' in data ? null : { preparado: [...previous.preparado, ...data.preparado], noPreparado: data.noPreparado };
  if (merged) {
    await host()
      .fs.writeFile(dataPath, JSON.stringify(merged, null, 2))
      .catch((error) => log.error(`preview pull request #${prNumber}: no se pudieron guardar los datos completados`, error));
  }
  // The tab shows all of what's ready; a failed completion keeps the earlier.
  await markPrepared(prNumber, merged ?? undefined);
  return { data };
}
