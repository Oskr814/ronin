import type { TurnResult } from '@platform/integrations/contract/agent.js';
import type { ChatMessage, ChatMode } from './types.js';

// What a turn in Cambiar (#1079) needs besides the agent: the branch's
// workshop, held while the turn runs, and the commit it leaves. The same
// rules as a change asked of the PR's companion (domains/review/companion):
// one person at a time has unsent changes, one commit per turn, nothing
// pushed. change-ops.ts is the real one; a test stands in for it.

export interface ChangeOps {
  // Why `login` can't change the branch now (someone else's unsent changes,
  // some set apart, no open change); null when they can.
  refused(login: string): Promise<string | null>;
  // `fn` holding the workshop, brought up to date first: false, without
  // running it, when something else holds it.
  hold(fn: () => Promise<void>): Promise<boolean>;
  // What holds it, as the conversation says it while it waits.
  holder(): Promise<string>;
  // How the agent writes the subject of its commit: like the branch's.
  subjectRule(): Promise<string>;
  // The change of one answer, from its start.
  begin(asked: { login: string; n: number; request: string }): Promise<ChangeWork>;
}

export interface ChangeWork {
  // Each file the agent writes.
  onEdit(path: string): void;
  // The commit of what it wrote, the hooks' refusals back to it through
  // `fix`: the answer's text, and a line about the commit (null when it
  // wrote nothing).
  commit(reply: string, fix: (text: string) => Promise<TurnResult>): Promise<{ text: string; line: string | null }>;
  // What it wrote, thrown away: the answer was stopped or failed.
  drop(why: string): Promise<void>;
}

export const modeOf = (m: Pick<ChatMessage, 'mode'>): ChatMode => m.mode ?? 'ask';

// What the agent reads with a turn in Cambiar, and with the first in
// Preguntar after one: it can't edit any more.
export const CHANGE_TEXT = [
  'En este turno puedes cambiar el código de tu carpeta, que es la rama del cambio: con Edit y Write, `git rm` para borrar un archivo, y los comandos con los que el repositorio se construye y se prueba (pnpm, npm, make y parecidos) para comprobar lo que cambiaste.',
  'Si las pruebas necesitan una base de datos u otro servicio del compose del repositorio, levántalo con `ronin-act services.up` y apunta las pruebas a los puertos que devuelve, o córrelas dentro del servicio con `ronin-act services.run`. Siguen arriba mientras dure la conversación.',
  // Each turn, not only in the introduction: a session resumed from before #1447 never read it there.
  'Si `ronin-act` lista `preview.restart`, la preview está arriba y corre desde tu carpeta, pero solo muestra lo que su servicio recarga solo. Antes de responder, mira cómo arranca el servicio que usa lo que cambiaste (su comando en el compose o en `ronin.app.json`): si no recarga ese cambio, corre `ronin-act preview.restart` una vez, después de tu última edición, y di cómo quedó. No le dejes el reinicio a la persona.',
  'Haz solo lo que te pide el mensaje. No hagas commit ni push y no actúes en GitHub: al terminar tu respuesta, ronin hace un commit con lo que escribiste, sin enviarlo; quien te lo pidió decide si se envía.',
  'Responde en texto qué cambiaste y en qué archivos, y termina con una línea `Commit: <asunto>`, el asunto del commit.',
].join(' ');
export const ASK_AGAIN_TEXT = '(Este turno es de Preguntar otra vez: lees, sin cambiar archivos.)';
