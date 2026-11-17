import { extname } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getItemDiscussions } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { evidenceUrl, publishEvidence } from '../product-app/evidence-store.js';
import { makePrototype, type PrototypeDraft } from '../portal/app-run.js';
import { distinctPairs } from '../portal/prototype.js';
import { knowledgeForRun, saveLearned } from '../knowledge/knowledge.js';
import { commandTask } from './prompts.js';

// A prototype of what an issue asks (/prototype <app> [qué], or Prototipar
// in the tablero): the app brought up from the base branch, the before, a
// draft change and the after, answered on the issue with the images and the
// diff. No branch nor PR is left. The engine is the portal's (app-run.ts);
// only the delivery is the issue's. See docs/DESIGN.md §11.11.

export interface PrototypeWorkerRequest {
  repo: string;
  issueNumber: number;
  appName: string;
  instruction?: string;
  // The issue comments that asked for it, and what was asked from the
  // tablero (#446): each is answered.
  trigger: { commentIds: number[]; commands?: number[] };
}

export function launchPrototypeWorker(request: PrototypeWorkerRequest): void {
  const pid = launchWorker('domains/commands/prototype-worker', request);
  log.info(`prototipo issue #${request.issueNumber}: worker lanzado (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}

export interface PublishedImage {
  url: string;
  nota?: string;
  viewport: 'desktop' | 'mobile';
}

export interface PrototypeResult {
  appName: string;
  resumen: string;
  mensaje?: string;
  decidir?: string[];
  antes: PublishedImage[];
  despues: PublishedImage[];
  patch: string;
}

// GitHub caps a comment at 65 536 characters; the images and text above the
// diff take a few thousand at most.
const MAX_PATCH = 40_000;

function imageTag(img: PublishedImage): string {
  const alt = (img.nota ?? 'captura').replace(/"/g, "'");
  return `<img src="${img.url}" alt="${alt}" width="${img.viewport === 'mobile' ? 320 : 720}">`;
}

// `asker`: who asked from the tablero, said since the comment is ronin's.
export function renderPrototypeComment(result: PrototypeResult, login: string, asker?: string): string {
  const lines = [`### Prototipo en \`${result.appName}\``, ''];
  if (asker) lines.push(`_Lo pidió ${asker} desde el tablero._`, '');
  lines.push(result.mensaje ?? result.resumen, '');
  const pairs = Math.max(result.antes.length, result.despues.length);
  for (let i = 0; i < pairs; i++) {
    const before = result.antes[i];
    const after = result.despues[i];
    if (before) lines.push(`**Antes**${before.nota ? `: ${before.nota}` : ''}`, '', imageTag(before), '');
    if (after) lines.push(`**Después**${after.nota ? `: ${after.nota}` : ''}`, '', imageTag(after), '');
  }
  if (result.mensaje)
    lines.push(
      '<details><summary>Para el equipo</summary>',
      '',
      result.resumen,
      ...(result.decidir?.length ? ['', '**Para decidir**', ...result.decidir.map((d) => `- ${d}`)] : []),
      '',
      '</details>',
      '',
    );
  if (result.patch) {
    const patch = result.patch.length > MAX_PATCH ? `${result.patch.slice(0, MAX_PATCH)}\n… (recortado)` : result.patch;
    lines.push('<details><summary>Cambio borrador usado para el después</summary>', '', '```diff', patch, '```', '', '</details>', '');
  }
  lines.push(
    `_Es un borrador para discutir: no hay rama ni pull request. Para que lo implemente, asígname el issue; para otro prototipo, \`@${login} /prototype ${result.appName} <qué cambiar>\` aquí mismo o **Prototipar** en el tablero._`,
  );
  return lines.join('\n');
}

export function renderPrototypeFailed(appName: string, reason: string): string {
  return `No pude hacer el prototipo en \`${appName}\`: ${reason.split('\n')[0].slice(0, 300)}`;
}

// The pairs worth showing (distinctPairs: none repeated, none unchanged), to
// the evidence branch: GitHub shows them from there.
async function publishImages(issueNumber: number, draft: PrototypeDraft): Promise<{ antes: PublishedImage[]; despues: PublishedImage[] }> {
  const keep = new Set(await distinctPairs(draft));
  const prefix = `issues/${issueNumber}/prototipo-${Date.now()}`;
  const files: Array<{ src: string; path: string }> = [];
  const meta: Array<{ kind: 'antes' | 'despues'; nota?: string; viewport: 'desktop' | 'mobile'; path: string }> = [];
  for (const kind of ['antes', 'despues'] as const) {
    for (const [i, shot] of draft[kind].entries()) {
      if (!keep.has(i)) continue;
      const path = `${prefix}/${kind}-${i + 1}${extname(shot.path).toLowerCase()}`;
      files.push({ src: shot.path, path });
      meta.push({ kind, viewport: shot.viewport, path, ...(shot.nota ? { nota: shot.nota } : {}) });
    }
  }
  const published = { antes: [] as PublishedImage[], despues: [] as PublishedImage[] };
  if (!files.length) return published;
  const sha = await publishEvidence(activeRepo().productRepoPath, files, `prototipo del issue #${issueNumber}`);
  for (const m of meta) published[m.kind].push({ url: evidenceUrl(sha, m.path), viewport: m.viewport, ...(m.nota ? { nota: m.nota } : {}) });
  return published;
}

// Inside withActiveRepo and the repo's prototype lock. Throws what failed,
// for the comment that says so (PrototypeDeclined: the agent said no).
export async function runIssuePrototype(request: Pick<PrototypeWorkerRequest, 'issueNumber' | 'appName' | 'instruction'>): Promise<PrototypeResult> {
  const { issueNumber, appName } = request;
  const issue = (await getItemDiscussions(issueNumber, undefined)).issue;
  return makePrototype(
    {
      key: `issue-${issueNumber}`,
      appName,
      task: async (base) =>
        commandTask({
          type: 'issue-prototype',
          issueNumber,
          title: issue?.title ?? '',
          body: issue?.body ?? '',
          ...(request.instruction ? { instruction: request.instruction } : {}),
          ...base,
          knowledge: await knowledgeForRun(appName, base.outDir),
        }),
    },
    async (draft) => {
      await saveLearned(appName, draft.learned, draft.script ? { script: draft.script } : {}).catch((error) =>
        log.error(`prototipo issue #${issueNumber}: no se pudo guardar la bitácora`, error),
      );
      return {
        appName,
        resumen: draft.resumen,
        ...(draft.mensaje ? { mensaje: draft.mensaje } : {}),
        ...(draft.team?.decide.length ? { decidir: draft.team.decide } : {}),
        ...(await publishImages(issueNumber, draft)),
        patch: draft.patch,
      };
    },
  );
}
