import { extname, join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { explorationTask } from './prompts.js';
import { appDown, appUp, checkoutAgent } from '@domains/runtime/app.js';
import { withAppTurn } from '@domains/runtime/budget.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { loginAllUsers, renderHtmlToPng } from '@domains/runtime/browser.js';
import { loadAppDefinition } from '@domains/runtime/manifest.js';
import { log } from '@platform/logger.js';
import { evidenceUrl, publishEvidence } from '@domains/runtime/evidence-store.js';
import { findingFileName, loadMemory, parseFinding, serializeFinding } from './memory.js';
import { explorationOutDir } from './inventory.js';
import { afterImagePath, parseRedoResult, replaceAfterImage, replaceDraftPatch } from './output.js';
import { ensureCleanCheckout, loginIn, mcpServer, originsOf } from '@domains/runtime/run-browser.js';
import { host } from '@platform/host/host.js';

// A reviewer said a finding's "after" image is wrong (domains/explorations/flow.ts's
// feedback, "editar" with "rehacerDespues"): bring the app up, have an agent
// redo the after on the running app — one browser, at the finding's
// viewport and role — push the new image to the evidence branch and swap it
// into the finding. Runs in the exploration worker, like a run.

export interface RedoRequest {
  findingId: string;
  instruction: string;
}

// The new after replaces the old one in the evidence branch: same file, a
// new commit. The finding's link still changes (links are pinned to a
// commit), but the branch keeps one after per finding. A finding with no
// after yet gets one next to where a run would have put it.
export function redoPath(body: string, appName: string, findingId: string, ext: string): string {
  const current = afterImagePath(body);
  if (!current) return `${appName}/redo/${findingId}/despues${ext}`;
  return `${current.slice(0, current.length - extname(current).length)}${ext}`;
}

// Returns the ids whose after was redone; the others failed and were logged.
// The app comes up in its turn of the budget of apps (domains/runtime/budget.ts).
export async function redoAfterImages(opts: RedoOptions): Promise<string[]> {
  return withAppTurn(`exploración ${opts.appName}`, () => redoOnApp(opts));
}

interface RedoOptions {
  appName: string;
  codeDir: string;
  memoryDir: string;
  requests: RedoRequest[];
}

async function redoOnApp(opts: RedoOptions): Promise<string[]> {
  const app = await loadAppDefinition(opts.codeDir, opts.appName);
  const done: string[] = [];
  const as = await checkoutAgent(opts.codeDir);
  const session = await appUp(opts.codeDir, opts.appName, as ? { as } : {});
  try {
    const authStates = await loginAllUsers(session);
    const origins = originsOf(session.baseUrl, session.ctx.ports, session.ctx.port);
    for (const request of opts.requests) {
      const meta = (await loadMemory(opts.memoryDir)).findings.find((f) => f.id === request.findingId);
      if (!meta || !authStates[meta.rol]) {
        log.error(`exploración: no encontré la ficha ${request.findingId} o su rol para rehacer el después`);
        continue;
      }
      const findingFile = join(opts.memoryDir, 'findings', findingFileName(meta));
      const outDir = join(explorationOutDir(), `redo-${opts.appName}-${meta.id}-${Date.now()}`);
      await host().fs.mkdir(join(outDir, meta.viewport), { recursive: true });
      const mcpConfigPath = join(outDir, 'mcp.json');
      const login = await loginIn(outDir, authStates[meta.rol], meta.rol);
      await host().fs.writeFile(
        mcpConfigPath,
        JSON.stringify({ mcpServers: { browser: mcpServer(app, meta.viewport, login, join(outDir, meta.viewport), origins) } }, null, 2),
      );
      const outputPath = join(outDir, 'result.json');
      try {
        await runAgentTask(
          explorationTask({
            type: 'explore-redo-after',
            appName: opts.appName,
            appPath: app.path,
            checkoutDir: opts.codeDir,
            outDir,
            outputPath,
            mcpConfigPath,
            baseUrl: session.baseUrl,
            homePath: app.homePath ?? '/',
            role: meta.rol,
            viewport: meta.viewport,
            findingId: meta.id,
            findingFile,
            instruction: request.instruction,
          }),
        );
        const result = parseRedoResult(await host().fs.readFile(outputPath, 'utf8'), outDir);
        let src = result.imagen;
        if (/\.html?$/i.test(src)) {
          src = join(outDir, 'despues.png');
          await renderHtmlToPng(result.imagen, src, app.viewports[meta.viewport]);
        }
        const finding = parseFinding(await host().fs.readFile(findingFile, 'utf8'));
        const path = redoPath(finding.body, opts.appName, meta.id, extname(src).toLowerCase());
        const sha = await publishEvidence(activeRepo().productRepoPath, [{ src, path }], `después rehecho de ${meta.id}`);
        let body = replaceAfterImage(finding.body, { url: evidenceUrl(sha, path), ...(result.nota ? { nota: result.nota } : {}) }, meta.viewport);
        const patchFile = join(outDir, 'despues.patch');
        const patch = (await host().fs.exists(patchFile)) ? (await host().fs.readFile(patchFile, 'utf8')).trim() : '';
        if (patch) body = replaceDraftPatch(body, patch);
        await host().fs.writeFile(findingFile, serializeFinding({ ...finding, body }));
        done.push(meta.id);
      } catch (error) {
        log.error(`exploración: no se pudo rehacer el después de ${meta.id}`, error);
      } finally {
        await ensureCleanCheckout(opts.codeDir, app.path).catch((error) => log.error('exploración: no se pudo limpiar el checkout', error));
        await host().fs.rm(mcpConfigPath, { force: true });
      }
    }
  } finally {
    await appDown(opts.codeDir);
  }
  return done;
}
