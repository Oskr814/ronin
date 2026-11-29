import type { QueryClient } from '@tanstack/react-query';
import type { ShellActions } from '@apps/dashboard/src/shell/hooks.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import type { PartQa } from './components/StopTalk.js';
import type { PendingReview } from './diff.js';
import { rereadFiles } from './model.js';
import { partId, questionComment } from './presentation.js';
import type { FilesApi } from './useFilesApi.js';
import type { Tour } from './useTour.js';

interface Args {
  key: string;
  t: Tour;
  api: FilesApi;
  headSha: string;
  review: PendingReview | null;
  decidable: boolean | undefined;
  canAsk: boolean;
  w: Words;
  shell: ShellActions;
  qc: QueryClient;
}

// What the current part's balloon can do (#479): its questions, asking one,
// taking one to the person's review, and "Me convence". None off a part.
export function partQa({ key, t, api, headSha, review, decidable, canAsk, w, shell, qc }: Args): PartQa | undefined {
  const { stop, tourPath, pres, at, qAt, setQAt, pq, reviewed, partActions, stale } = t;
  const { action, failed } = api;
  const curPart = stop && stop.part >= 0 ? { path: tourPath!, part: stop.part, lines: pres!.files[stop.file].parts[stop.part] } : null;
  if (!curPart) return undefined;

  return {
    open: qAt === at,
    toggle: () => setQAt(qAt === at ? null : at),
    asked: (pq.data?.questions ?? []).filter((x) => x.path === curPart.path && x.part === curPart.part),
    reviewed: reviewed.has(partId(curPart.path, curPart.part)),
    setReviewed: (on) =>
      void partActions.setReviewed(curPart.path, curPart.part, on).catch((e) => {
        if (!failed(e)) shell.toast(`No se pudo marcar la parte: ${(e as Error).message}`);
      }),
    canAsk,
    canComment: stale
      ? `La presentación es de una versión anterior: sus líneas pueden no coincidir con ${w.change.the}`
      : !canAsk
        ? 'Comentar necesita el permiso de acciones en el repositorio'
        : null,
    async ask(question) {
      try {
        await partActions.ask(curPart.path, curPart.part, question);
        return true;
      } catch (e) {
        if (!failed(e)) shell.toast(`No se pudo preguntar: ${(e as Error).message}`);
        return false;
      }
    },
    // Into the person's review (started if needed), on the part's lines.
    async comment(question, answer) {
      const { from, to, old } = curPart.lines;
      try {
        await action({
          action: 'comment',
          path: curPart.path,
          commitId: headSha,
          subject: 'line',
          side: old ? 'LEFT' : 'RIGHT',
          line: to,
          ...(from !== to ? { startLine: from } : {}),
          text: questionComment(question, answer, w),
          review: true,
        });
        shell.toast(review ? 'Sumado a tu revisión.' : `Empezaste una revisión: nadie la ve hasta que la mandes${decidable ? ' con Ajustar' : ''}.`);
        void rereadFiles(qc, shell, key);
      } catch (e) {
        if (!failed(e)) shell.toast(`No se pudo comentar: ${(e as Error).message}`);
      }
    },
  };
}
