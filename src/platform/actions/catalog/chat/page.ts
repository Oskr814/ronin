import { z } from 'zod';
import { app, text } from './fields.js';

// The page's buttons the chat didn't ask for yet (#1146, 1): each one the
// same as its button, done at once with a card of what was done (#1334). Their text is the
// page's: the reason that goes as a comment, what to look at.

const reason = text.optional().describe('Por qué, si la persona lo dijo: queda como comentario suyo');

const focus = (what: string) => text.optional().describe(what);

export const PAGE_CHAT_ACTIONS = {
  // No button of the page: only the chat asks for it.
  'pr.ask-review': {
    summary:
      'Le pide a alguien la review del pull request de la página, a nombre de la persona: le llega un aviso. Pídelo solo si la persona te lo pide y dice a quién. Va su usuario en la integración de código (`ana-dev`), no su nombre: si no lo sabes, pregúntalo, no lo adivines. No aprueba nada. Se hace en el momento.',
    input: z
      .object({
        people: z
          .array(
            z
              .string()
              .trim()
              .regex(/^@?[A-Za-z0-9][\w.-]{0,99}$/, { message: 'un usuario, como ana-dev' })
              .transform((login) => login.replace(/^@/, '')),
          )
          .min(1)
          .max(10)
          .describe('Los usuarios a los que se les pide'),
      })
      .strict(),
  },
  'pr.resolve-conflicts': {
    summary:
      'Pide a ronin traer la rama base al pull request y resolver lo que git no pudo, como Resolver conflictos; sin conflictos, solo lo pone al día. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({}).strict(),
  },
  'pr.auto-merge-on': {
    summary:
      'Pide activar el auto-merge del pull request: se mergea solo cuando esté aprobado y con los checks en verde. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({}).strict(),
  },
  'pr.auto-merge-off': {
    summary: 'Pide desactivar el auto-merge del pull request: espera a que alguien lo mergee. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({}).strict(),
  },
  'pr.internal-review': {
    summary:
      'Pide volver a correr la review interna del pull request, cuando la página la ofrece porque no corrió en el último commit. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({}).strict(),
  },
  'work.pause': {
    summary:
      'Pide pausar el trabajo, como Pausar: ronin no lanza nada más de él hasta Reanudar. Lo que ya corre termina. Con el motivo, si la persona lo dijo. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ reason: text.optional().describe('Por qué se pausa: lo ve quien abra el trabajo') }).strict(),
  },
  'run.cancel': {
    summary:
      'Pide cancelar la corrida en curso del trabajo: corta al agente ahora y deja el trabajo pausado hasta reanudarlo. Lo que ya subió queda en su rama; lo demás se pierde. Para que no empiece nada más sin cortar lo que corre, work.pause. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ reason }).strict(),
  },
  'work.resume': {
    summary: 'Pide reanudar el trabajo pausado, como Reanudar. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({}).strict(),
  },
  'work.finish': {
    summary:
      'Pide marcar el trabajo como hecho, como Marcar como hecho: ronin deja de trabajarlo y el tracker lo muestra cerrado como completado. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ reason }).strict(),
  },
  'work.discard': {
    summary:
      'Pide descartar el trabajo, como Descartar: ronin deja de trabajarlo y el tracker lo muestra cerrado como no planeado. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ reason }).strict(),
  },
  'issue.close': {
    summary:
      'Pide cerrar el issue como no planeado, como Cerrar el issue: ronin deja de trabajarlo. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ reason }).strict(),
  },
  'issue.spike': {
    summary:
      'Pide a ronin investigar el issue en solo lectura, como Investigar (spike): agrega una sección de contexto al issue, sin tomarlo ni abrir un pull request. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ text: focus('Qué investigar, si la persona lo dijo'), app: app.optional() }).strict(),
  },
  'issue.prototype': {
    summary:
      'Pide a ronin prototipar el issue, como Prototipar: levanta la aplicación con un cambio borrador y deja en el issue las capturas del antes y el después, sin rama ni pull request. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ text: focus('Qué mostrar, además de lo que dice el issue'), app: app.optional() }).strict(),
  },
  'issue.explore': {
    summary:
      'Pide a ronin explorar la aplicación con el issue como foco, como Explorar: la usa como cada rol y deja fichas con el antes y el después. No cambia el código. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ text: focus('En qué fijarse, además de lo que dice el issue'), app: app.optional() }).strict(),
  },
  'work.link-pr': {
    summary:
      'Pide vincular al issue un pull request que ya existe en el repositorio, como Vincular un pull request: uno de los `prs` que da page.actions. ronin no lo trabaja. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ pr: z.number().int().positive().describe('El número del pull request, de los que da page.actions') }).strict(),
  },
} as const;

// The id of each one in the item's list (items/types.ts's ActionId): all leave a card but
// asking for a review, a step of the answer that says of whom.
export const PAGE_CHAT_ACTION_OF = {
  'pr.ask-review': { action: 'ask-review', card: false },
  'pr.resolve-conflicts': { action: 'resolve-conflicts', card: true },
  'pr.auto-merge-on': { action: 'auto-merge-on', card: true },
  'pr.auto-merge-off': { action: 'auto-merge-off', card: true },
  'pr.internal-review': { action: 'internal-review', card: true },
  'work.pause': { action: 'pause-work', card: true },
  'run.cancel': { action: 'cancel-run', card: true },
  'work.resume': { action: 'resume-work', card: true },
  'work.finish': { action: 'finish-work', card: true },
  'work.discard': { action: 'discard-work', card: true },
  'issue.close': { action: 'close-issue', card: true },
  'issue.spike': { action: 'spike', card: true },
  'issue.prototype': { action: 'prototype', card: true },
  'issue.explore': { action: 'explore', card: true },
  'work.link-pr': { action: 'link-pr', card: true },
} as const satisfies Record<keyof typeof PAGE_CHAT_ACTIONS, { action: string; card: boolean }>;
