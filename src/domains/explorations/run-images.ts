import { extname, join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';
import { evidenceUrl, publishEvidence } from '@domains/product-app/evidence-store.js';
import { renderHtmlToPng } from '@domains/product-app/browser.js';
import type { AppDefinition, EvidenceFile } from '@domains/product-app/types.js';
import type { Candidate, FindingImage } from './types.js';

// At most this many "before" screenshots per finding reach the team.
const MAX_BEFORE = 3;

// The kept findings' screenshots, pushed to the evidence branch in one
// commit: the "before" ones the explorer took, and the "after" — rendered to
// PNG first when the explorer drew it in HTML. Returns finding id → its
// images; empty when nothing was published (disabled or the push failed),
// and the findings then describe their screenshots in text.
export async function publishImages(opts: {
  appName: string;
  app: AppDefinition;
  codeDir: string;
  runId: string;
  outRoot: string;
  items: Array<{ id: string; candidate: Candidate }>;
  publish: boolean;
}): Promise<Map<string, { antes?: FindingImage[]; despues?: FindingImage }>> {
  const result = new Map<string, { antes?: FindingImage[]; despues?: FindingImage }>();
  if (!opts.publish) return result;
  const files: EvidenceFile[] = [];
  const planned: Array<{ id: string; antes: Array<{ path: string; nota?: string }>; despues?: { path: string; nota?: string } }> = [];
  for (const { id, candidate: c } of opts.items) {
    const prefix = `${opts.appName}/${opts.runId}/${id}`;
    const before: Array<{ path: string; nota?: string }> = [];
    for (const shot of c.evidencia.filter((e) => e.tipo === 'screenshot')) {
      if (before.length >= MAX_BEFORE || !(await host().fs.exists(shot.detalle))) continue;
      const path = `${prefix}/antes-${before.length + 1}${extname(shot.detalle).toLowerCase()}`;
      files.push({ src: shot.detalle, path });
      before.push({ path, ...(shot.nota ? { nota: shot.nota } : {}) });
    }
    let after: { path: string; nota?: string } | undefined;
    if (c.despues && (await host().fs.exists(c.despues.imagen))) {
      let src = c.despues.imagen;
      if (/\.html?$/i.test(src)) {
        const png = join(opts.outRoot, `${id}-despues.png`);
        src = await renderHtmlToPng(src, png, opts.app.viewports[c.viewport]).then(
          () => png,
          (error) => {
            log.error(`exploración: no se pudo renderizar el después de ${id}`, error);
            return '';
          },
        );
      }
      if (src) {
        const path = `${prefix}/despues${extname(src).toLowerCase()}`;
        files.push({ src, path });
        after = { path, ...(c.despues.nota ? { nota: c.despues.nota } : {}) };
      }
    }
    planned.push({ id, antes: before, ...(after ? { despues: after } : {}) });
  }
  if (files.length === 0) return result;
  // From the shared repo: never ronin's git in the agent's clone.
  const sha = await publishEvidence(activeRepo().productRepoPath, files, `exploración ${opts.appName} ${opts.runId}`).catch((error) => {
    log.error('exploración: no se pudieron publicar las capturas', error);
    return undefined;
  });
  if (!sha) return result;
  for (const p of planned) {
    result.set(p.id, {
      ...(p.antes.length ? { antes: p.antes.map((a) => ({ url: evidenceUrl(sha, a.path), ...(a.nota ? { nota: a.nota } : {}) })) } : {}),
      ...(p.despues ? { despues: { url: evidenceUrl(sha, p.despues.path), ...(p.despues.nota ? { nota: p.despues.nota } : {}) } } : {}),
    });
  }
  return result;
}
