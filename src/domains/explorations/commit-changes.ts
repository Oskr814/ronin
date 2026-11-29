import type { CommitChange } from '@platform/git/commit-style.js';
import { issueRef, type IssueId } from './memory.js';

// What each commit of the exploration flow says: the change for the commit
// style, with a fallback subject in English and Spanish.

// "F-0001, F-0002" for a few ids, "F-0001–F-0008" for many.
export function idList(ids: string[]): string {
  const sorted = [...ids].sort();
  return sorted.length <= 3 ? sorted.join(', ') : `${sorted[0]}–${sorted[sorted.length - 1]}`;
}

function joinParts(parts: string[], and: string): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} ${and} ${parts[parts.length - 1]}`;
}

export function runCommitChange(appName: string, runId: string, findings: Array<{ id: string; titulo: string; gravedad: string }>): CommitChange {
  const ids = findings.map((f) => f.id);
  return {
    description:
      findings.length > 0
        ? `An exploration run (${runId}) of the app "${appName}" adds these findings to the exploration memory:\n${findings.map((f) => `- ${f.id} [${f.gravedad}] ${f.titulo}`).join('\n')}`
        : `An exploration run (${runId}) of the app "${appName}" found nothing new; only its run record and the app's function inventory change.`,
    fallback:
      findings.length > 0
        ? {
            en: `add ${findings.length} ${appName} finding${findings.length === 1 ? '' : 's'} (${idList(ids)})`,
            es: `agregar ${findings.length} hallazgo${findings.length === 1 ? '' : 's'} de ${appName} (${idList(ids)})`,
          }
        : { en: `record ${appName} run ${runId} with no new findings`, es: `registrar la corrida ${runId} de ${appName} sin hallazgos nuevos` },
  };
}

export interface FeedbackChange {
  findingId: string;
  titulo: string;
  kind: 'rechazada' | 'editada';
  detail: string;
  redo?: boolean;
}

export function feedbackCommitChange(prNumber: number, changes: FeedbackChange[], knowledge: Array<{ app: string; texto: string }> = []): CommitChange {
  const rejected = changes.filter((c) => c.kind === 'rechazada').map((c) => c.findingId);
  const edited = changes.filter((c) => c.kind === 'editada').map((c) => c.findingId);
  const apps = [...new Set(knowledge.map((k) => k.app))].sort();
  const en = [
    ...(rejected.length ? [`reject ${idList(rejected)}`] : []),
    ...(edited.length ? [`update ${idList(edited)}`] : []),
    ...(apps.length ? [`note team decisions for ${apps.join(', ')}`] : []),
  ];
  const es = [
    ...(rejected.length ? [`rechazar ${idList(rejected)}`] : []),
    ...(edited.length ? [`corregir ${idList(edited)}`] : []),
    ...(apps.length ? [`anotar decisiones del equipo para ${apps.join(', ')}`] : []),
  ];
  const lines = [
    ...changes.map(
      (c) =>
        `- ${c.findingId} ("${c.titulo}") ${c.kind === 'rechazada' ? 'rejected' : 'edited'}: ${c.detail}${c.redo ? ' (its after image will be redone)' : ''}`,
    ),
    ...knowledge.map((k) => `- added to the ${k.app} knowledge file, so later explorations leave it alone: ${k.texto}`),
  ];
  return {
    description: `Applies review feedback from PR #${prNumber} to the exploration memory:\n${lines.join('\n')}`,
    fallback: { en: `${joinParts(en, 'and')} from PR #${prNumber} review`, es: `${joinParts(es, 'y')} según la review del pull request #${prNumber}` },
  };
}

export function approveCommitChange(
  prNumber: number,
  approved: Array<{ id: string; titulo: string }>,
  rejected: Array<{ id: string; titulo: string; motivo: string }> = [],
): CommitChange {
  const ids = approved.map((a) => a.id);
  const out = rejected.map((r) => r.id);
  const rejections = rejected.length
    ? `\n\nRejected by the team before approving, with the reason kept in the app's knowledge:\n${rejected.map((r) => `- ${r.id} ${r.titulo}: ${r.motivo}`).join('\n')}`
    : '';
  return {
    description: `PR #${prNumber} was approved: marks its findings still standing as approved and records the issue opened for each one:\n${approved.map((a) => `- ${a.id} ${a.titulo}`).join('\n')}${rejections}`,
    fallback:
      ids.length > 0
        ? {
            en: `approve ${idList(ids)}${out.length ? ` and reject ${idList(out)}` : ''} from PR #${prNumber}`,
            es: `aprobar ${idList(ids)}${out.length ? ` y rechazar ${idList(out)}` : ''} del pull request #${prNumber}`,
          }
        : out.length > 0
          ? { en: `reject ${idList(out)} from PR #${prNumber}`, es: `rechazar ${idList(out)} del pull request #${prNumber}` }
          : { en: `record the issues of PR #${prNumber}`, es: `anotar los issues del pull request #${prNumber}` },
  };
}

export function redoCommitChange(redone: Array<{ id: string; titulo: string }>): CommitChange {
  const ids = redone.map((r) => r.id);
  return {
    description: `Replaces the "after" screenshot of these findings with a new one that applies the review's corrections:\n${redone.map((r) => `- ${r.id} ${r.titulo}`).join('\n')}`,
    fallback: { en: `redo the after image of ${idList(ids)}`, es: `rehacer la imagen del después de ${idList(ids)}` },
  };
}

export function developCommitChange(prNumber: number, developed: Array<{ id: string; titulo: string; issue: IssueId }>): CommitChange {
  const ids = developed.map((d) => d.id);
  return {
    description: `Before PR #${prNumber} is approved, these findings were sent to development: marks them approved and records the issue opened for each one:\n${developed.map((d) => `- ${d.id} ${d.titulo} (${issueRef(d.issue)})`).join('\n')}`,
    fallback: { en: `send ${idList(ids)} to development from PR #${prNumber}`, es: `mandar ${idList(ids)} a desarrollar desde el pull request #${prNumber}` },
  };
}
