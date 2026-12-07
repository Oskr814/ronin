import { dirname } from 'node:path';
import type { AgentTask, PreparedTask } from '@platform/agents/agent-task.js';
import { fence, fenceBlock, repoUrl } from '@platform/agents/prompts.js';
import { LIMITS } from './proposals.js';

// What the agent is told to read a meeting's notes (#62); platform/agents/agent-task.ts
// runs it and read.ts checks what it wrote (proposals.ts).

export interface MeetingTask {
  // Read only, on a detached checkout of the base branch: it proposes, the
  // supervisor writes nothing anywhere until someone approves.
  type: 'meeting-read';
  meetingNumber: number;
  title: string;
  checkoutDir: string;
  // The notes, one line per numbered line ("[12] …").
  notesPath: string;
  // The open issues, Linear's projects, cycles and people, and what other
  // meetings already proposed (read.ts writes it).
  contextPath: string;
  outputPath: string;
  // Whether the repo uses Linear: without it there are no projects.
  linear: boolean;
  // What the team asked to adjust of what it proposed (#841), since its
  // last answer; with the session lost, all of it.
  adjust?: Array<{ by: string; text: string }>;
  // It goes on the session that read the meeting before: it knows the notes.
  resumed?: boolean;
  // What it proposed before, when the session that did is gone.
  previousPath?: string;
  session?: NonNullable<PreparedTask['conversation']>;
}

export function meetingTask(task: MeetingTask): AgentTask & MeetingTask {
  return { ...task, prepare: async () => buildMeetingTask(task) };
}

// How to read them and what to write is the skill's (read-meeting, #257);
// this is the run: the meeting, its files, Linear or not, and the limits.
// An adjustment the team asked for (#841): to the agent that read the
// notes, only the messages; to a new one, also what was proposed before.
function adjustment(task: MeetingTask): string[] {
  if (!task.adjust?.length) return [];

  const asked = task.adjust.map((m, i) => fenceBlock(`AJUSTE_${i + 1}`, `${m.by}: ${m.text}`)).join('\n');
  const before = task.resumed
    ? 'Ya leíste estas notas en esta sesión y propusiste trabajo; las notas y el contexto están de nuevo en esas rutas, y el contexto pudo cambiar.'
    : `Ya se propuso trabajo de estas notas: ${task.previousPath}.`;

  return [
    `${before} El equipo pide ajustar lo propuesto:\n${asked}`,
    'Escribe de nuevo la salida completa, con los ajustes, y en "respuesta" di qué cambiaste.',
  ];
}

function buildMeetingTask(task: MeetingTask): PreparedTask {
  const n = task.meetingNumber;
  return {
    branch: `meeting-read@R-${n}`,
    checkout: { kind: 'dir', dir: task.checkoutDir },
    // It only reads (the notes, their context and the code) and writes its
    // proposals (#257): sealed, as the agent's user. The notes and their
    // context are in its output directory, which it gets for the run.
    sealed: { outputDir: dirname(task.outputPath) },
    label: `reunión R-${n}`,
    tag: `R-${n}`,
    ...(task.session ? { conversation: task.session } : {}),
    prompt: [
      `Usa la skill ronin:read-meeting. Eres ronin, en ${repoUrl()}: la reunión R-${n}, ${fence('TITLE', task.title)}.`,
      `Las notas: ${task.notesPath}. Su contexto: ${task.contextPath}.`,
      ...adjustment(task),
      task.linear ? 'El repo usa Linear.' : 'El repo no usa Linear: no hay proyectos.',
      `Como mucho ${task.linear ? `${LIMITS.projects} proyectos, ` : ''}${LIMITS.issues} issues y ${LIMITS.comments} comentarios.`,
      `Tu salida, el JSON de la skill: ${task.outputPath}`,
    ].join('\n\n'),
  };
}
