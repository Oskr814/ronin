import type { PreparedTask } from '@platform/agents/agent-task.js';
import { ActionRefused } from '@platform/actions/catalog.js';
import type { RunKnowledge } from '@platform/actions/executors.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { appsTouched, manifestAt } from '../runtime/manifest.js';
import { isEmpty, knowledgeIndex, knowledgeOn, parseLearned, prune, readKnowledge, saveLearned, staleIds } from './knowledge.js';

// The bitácora in the runs that change code (#442): a mention or comments
// on a PR, the internal review's fixes, a slice. They read it and write it
// through ronin's actions (knowledge.show, knowledge.learn) rather than a
// file in the prompt: they run as the agent's user, and what they need
// depends on what the PR touches. The repo's own bitácora (the zones and
// traps that aren't any app's) comes first; then each app's.

// What the agent names the repo's own bitácora by.
export const REPO_KNOWLEDGE = 'repo';

// The repo's apps and their folders, from the manifest at `sha` (or ronin's,
// #925), and the files that commit changed from the base branch: in root's
// repo, never in the agent's checkout. No manifest: no apps, only the
// repo's bitácora.
async function appsAt(sha: string): Promise<{ apps: Record<string, { path: string }>; changed: string[] }> {
  const repo = activeRepo();
  const git = async (args: string[]) => (await host().exec('git', args, { cwd: repo.productRepoPath, maxBuffer: 4 * 1024 * 1024 })).stdout;
  const apps: Record<string, { path: string }> = {};
  try {
    const parsed = JSON.parse((await manifestAt(sha, repo))?.raw ?? '{}') as { apps?: Record<string, { path?: unknown }> };
    for (const [name, app] of Object.entries(parsed.apps ?? {})) if (typeof app?.path === 'string') apps[name] = { path: app.path };
  } catch {
    // No manifest, or one that doesn't parse: the repo's bitácora alone.
  }
  const base = repo.worktreeBaseRef ?? config.worktreeBaseRef;
  const changed = await git(['diff', '--name-only', `${base}...${sha}`]).then(
    (out) => out.split('\n').filter(Boolean),
    () => [],
  );
  return { apps, changed };
}

async function indexOf(appName: string | null, sha: string): Promise<string> {
  const k = await readKnowledge(appName);
  prune(k);
  return isEmpty(k) ? '(vacía todavía)' : knowledgeIndex(k, await staleIds(k, sha));
}

export function runKnowledge(): RunKnowledge {
  let cached: { sha: string; at: Promise<Awaited<ReturnType<typeof appsAt>>> } | undefined;
  const appsOf = (sha: string) => {
    if (cached?.sha !== sha) cached = { sha, at: appsAt(sha) };
    return cached.at;
  };
  // The bitácora the agent named: the repo's, or one of its apps'.
  const resolve = async (sha: string, bitacora: string): Promise<string | null> => {
    if (bitacora === REPO_KNOWLEDGE) return null;
    const { apps } = await appsOf(sha);
    if (!Object.hasOwn(apps, bitacora)) {
      throw new ActionRefused(
        `no hay una bitácora "${bitacora}": son "${REPO_KNOWLEDGE}"${Object.keys(apps)
          .map((a) => `, "${a}"`)
          .join('')}`,
      );
    }
    return bitacora;
  };

  return {
    async show(sha, bitacora, ids) {
      if (bitacora === undefined) {
        // The repo's and those of the apps the PR touches (a repo of one
        // app: that one); the rest, by name, to ask for.
        const { apps, changed } = await appsOf(sha);
        const names = Object.keys(apps);
        const touched = names.length === 1 ? names : appsTouched(apps, changed);
        const shown = [null, ...touched];
        return {
          bitacoras: await Promise.all(shown.map(async (app) => ({ bitacora: app ?? REPO_KNOWLEDGE, indice: await indexOf(app, sha) }))),
          otras: names.filter((n) => !touched.includes(n)),
        };
      }
      const app = await resolve(sha, bitacora);
      if (!ids.length) return { bitacora, indice: await indexOf(app, sha) };
      const k = await readKnowledge(app);
      const stale = await staleIds(k, sha);
      const entries = [...k.screens, ...k.zones, ...k.traps].filter((e) => ids.includes(e.id));
      const missing = ids.filter((id) => !entries.some((e) => e.id === id));
      return {
        entradas: entries.map((e) => ({ ...e, ...(stale.has(e.id) ? { verificar: true } : {}) })),
        ...(missing.length ? { noEstan: missing } : {}),
      };
    },

    async learn(sha, bitacora, raw) {
      const app = await resolve(sha, bitacora);
      // Screens are an app's: the repo's own has none.
      const learned = parseLearned(app === null ? { ...raw, pantallas: [] } : raw);
      if (!learned)
        throw new ActionRefused(
          'no hay nada que guardar: cada zona necesita nombre, resumen y archivos; cada trampa, su texto; cada pantalla, su ruta y su nombre',
        );
      await saveLearned(app, learned, { commit: sha, use: 'code' });
      return {
        guardado: {
          zonas: learned.zones.length,
          pantallas: learned.screens.length,
          trampas: learned.traps.length,
          usadas: learned.used.length,
          borradas: learned.removed.length,
        },
      };
    },
  };
}

// tone: keep, a prompt for Claude.
const KNOWLEDGE_RULE = `Esta corrida tiene la bitácora del repo: lo que aprendieron corridas anteriores sobre dónde está cada cosa en el código, cómo se conecta y cómo se prueba. Usa también la skill ronin:code-knowledge: antes de buscar en el código, mira la bitácora con \`ronin-act knowledge.show\`; antes de result.report, deja lo que te costó encontrar con \`ronin-act knowledge.learn\`.`;

// A run that changes code, with the bitácora when the repo has it on
// (repos.json's knowledge.code): its two actions, what does them and the
// line that tells the agent. Unchanged otherwise.
export function withCodeKnowledge(task: PreparedTask): PreparedTask {
  if (!task.actions || !knowledgeOn(null, 'code')) return task;
  return {
    ...task,
    actions: { ...task.actions, allowed: [...task.actions.allowed, 'knowledge.show', 'knowledge.learn'] },
    knowledge: runKnowledge(),
    prompt: `${task.prompt}\n\n${KNOWLEDGE_RULE}`,
  };
}
