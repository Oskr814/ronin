import { S } from '../state.js';
import type { Update, VersionData } from './query.js';

// An update's steps (#1357), as scripts/updates.sh takes them. A server
// restarts its dashboard first and the runner when its runs end; on one's own
// machine it's all one, which goes once they've ended.

export type Step = Update['step'];

const order = (server: boolean): Step[] => ['download', 'origin', 'backup', ...(server ? (['restart', 'runs'] as const) : (['runs', 'restart'] as const))];

const runs = () => {
  const n = S.snap?.runner?.slots?.used ?? 0;

  return n === 0 ? 'lo que está en curso' : n === 1 ? '1 corrida' : `${n} corridas`;
};

export const DOING: Record<Step, () => string> = {
  download: () => 'Descargando',
  origin: () => 'Comprobando origen',
  backup: () => 'Respaldando la base',
  restart: () => 'Reiniciando el tablero',
  runs: () => `Terminando ${runs()}`,
};

const TO_DO: Record<Step, () => string> = {
  download: () => 'Descargar',
  origin: () => 'Comprobar origen',
  backup: () => 'Respaldar la base',
  restart: () => 'Reiniciar el tablero',
  runs: () => `Terminar ${runs()}`,
};

export interface StepLine {
  step: Step;
  kind: 'done' | 'now' | 'todo' | 'skipped';
  text: string;
}

export function stepsOf(update: Update, server: boolean): StepLine[] {
  const steps = order(server);
  const at = steps.indexOf(update.step);

  return steps.map((step, i) => {
    if (step === 'origin' && i < at && update.origin === 'unchecked')
      return { step, kind: 'skipped', text: 'Origen sin comprobar: hace falta una versión reciente de gh en el servidor, con la sesión iniciada' };
    if (i === at) return { step, kind: 'now', text: DOING[step]() };

    return { step, kind: i < at ? 'done' : 'todo', text: TO_DO[step]() };
  });
}

// The download is most of the wait.
export function percentOf(update: Update, server: boolean): number {
  const at = order(server).indexOf(update.step);
  if (at > 0) return 60 + at * 8;

  return update.total ? Math.round((update.bytes / update.total) * 60) : 0;
}

const WHY: Record<string, string> = {
  download: 'No se pudo descargar: GitHub no responde o se cortó la conexión.',
  space: 'No queda espacio en el disco de la máquina.',
  unpublished: 'Esa versión ya no está publicada.',
  older: 'La que corre es esa o una más nueva.',
  built: 'La que corre no es una versión publicada.',
  origin: 'No se pudo comprobar que la imagen es la publicada, y se descartó.',
  code: 'La copia del repositorio de la instalación tiene que estar en main, al día y sin cambios propios.',
  env: 'Falta algo obligatorio en el .env de la instalación. Nada cambió: updates.log, en el servidor, dice qué completar.',
  backup: 'No se pudo respaldar la base.',
  runner: 'El tablero ya está en esa versión, pero el runner no arrancó. Para volver a levantarlo, en el servidor: scripts/deploy.sh runner.',
  interrupted: 'Se cortó antes de terminar.',
  service: 'El servicio que actualiza no respondió.',
};

export const whyNot = (reason: string, version: string) => (reason === 'start' ? `${version} no arrancó.` : (WHY[reason] ?? 'Algo falló al actualizar.'));

export function failureOf(update: Update, { installed }: Pick<VersionData, 'installed'>): string {
  const { reason, version, back } = update;
  const why = whyNot(reason, version);
  if (reason === 'runner') return why;
  if (reason === 'start') return back ? `${why} La instalación volvió sola a ${installed}.` : why;

  return `${why} La instalación sigue en ${installed}.`;
}
