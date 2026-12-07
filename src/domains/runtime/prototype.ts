import { createHash } from 'node:crypto';
import { insideDir } from '@platform/fs/inside-dir.js';
import { host } from '@platform/host/host.js';
import { runOnApp, type PrototypeTarget } from './app-run.js';
import { parseTeamNotes } from './team-notes.js';
import type { PrototypeDraft, PrototypeShot, TeamNotes } from './types.js';

// A prototype on the running app (app-run.ts): the agent takes the before,
// makes a draft change and takes the after. A portal request's
// (domains/portal/prototype.ts), a spec's and an issue's (domains/spec/)
// share it; each delivers the draft its own way.

export interface PrototypeImage {
  // Absolute, inside the run's output dir.
  imagen: string;
  nota?: string;
}

export type PrototypeOutput =
  { resumen: string; mensaje?: string; equipo?: TeamNotes; bitacora?: unknown; antes: PrototypeImage[]; despues: PrototypeImage[] } | { error: string };

const MAX_IMAGES = 3;

function images(value: unknown, outDir: string): PrototypeImage[] {
  if (!Array.isArray(value)) return [];
  const result: PrototypeImage[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const { imagen, nota } = item as { imagen?: unknown; nota?: unknown };
    const path = insideDir(imagen, outDir);
    if (!path || !/\.(png|jpe?g|html?)$/i.test(path)) continue;
    result.push({ imagen: path, ...(typeof nota === 'string' && nota.trim() ? { nota: nota.trim().slice(0, 200) } : {}) });
  }
  return result.slice(0, MAX_IMAGES);
}

export function parsePrototypeResult(raw: string, outDir: string): PrototypeOutput {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('el resultado no es un objeto JSON');
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.error === 'string' && obj.error.trim()) return { error: obj.error.trim().slice(0, 1_000) };
  const after = images(obj.despues, outDir);
  if (after.length === 0) throw new Error('el resultado no trae ninguna imagen del después');
  const summary = typeof obj.resumen === 'string' && obj.resumen.trim() ? obj.resumen.trim().slice(0, 2_000) : 'Prototipo del cambio pedido.';
  const mensaje = typeof obj.mensaje === 'string' && obj.mensaje.trim() ? obj.mensaje.trim().slice(0, 2_000) : undefined;
  const equipo = parseTeamNotes(obj.equipo);
  // What it learned is the bitácora's to read (domains/knowledge's parseLearned).
  const bitacora = obj.bitacora ?? undefined;
  return {
    resumen: summary,
    ...(mensaje ? { mensaje } : {}),
    ...(equipo ? { equipo } : {}),
    ...(bitacora !== undefined ? { bitacora } : {}),
    antes: images(obj.antes, outDir),
    despues: after,
  };
}

// The agent said no meaningful prototype could be made (its "error"), as
// opposed to the run failing: trying again won't change its mind.
export class PrototypeDeclined extends Error {}

// A prototype: the agent takes the before, makes the draft and takes the
// after, and `deliver` gets them while the images still exist.
export function makePrototype<T>(target: PrototypeTarget, deliver: (draft: PrototypeDraft) => Promise<T>): Promise<T> {
  return runOnApp(target, async (run) => {
    const output = parsePrototypeResult(await host().fs.readFile(run.outputPath, 'utf8'), run.outDir);
    if ('error' in output) throw new PrototypeDeclined(output.error);
    const shots = { antes: [] as PrototypeShot[], despues: [] as PrototypeShot[] };
    const script = await run.script();
    for (const kind of ['antes', 'despues'] as const) {
      for (const [i, image] of output[kind].entries()) {
        shots[kind].push({ ...(await run.shot(image.imagen, `${kind}-${i + 1}`)), ...(image.nota ? { nota: image.nota } : {}) });
      }
    }
    return deliver({
      appName: run.appName,
      resumen: output.resumen,
      ...(output.equipo ? { team: output.equipo } : {}),
      ...(output.mensaje ? { mensaje: output.mensaje } : {}),
      ...shots,
      patch: await run.diff(),
      ...(script ? { script } : {}),
      ...(output.bitacora !== undefined ? { learned: output.bitacora } : {}),
    });
  });
}

// The pairs worth showing (#409), by their index: not one whose before and
// after are the same image (nothing changes there), nor the same pair
// again. Never none: when all are alike, the first stays.
export async function distinctPairs(draft: PrototypeDraft): Promise<number[]> {
  const digest = (shot: PrototypeDraft['antes'][number] | undefined) =>
    shot
      ? host()
          .fs.readFile(shot.path)
          .then(
            (data) => createHash('sha256').update(data).digest('hex'),
            () => shot.path,
          )
      : Promise.resolve('');
  const seen = new Set<string>();
  const keep: number[] = [];
  for (let i = 0; i < Math.max(draft.antes.length, draft.despues.length); i++) {
    const [before, after] = await Promise.all([digest(draft.antes[i]), digest(draft.despues[i])]);
    if (before && before === after) continue;
    if (seen.has(`${before} ${after}`)) continue;
    seen.add(`${before} ${after}`);
    keep.push(i);
  }
  return keep.length ? keep : [0];
}
