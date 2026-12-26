import { z } from 'zod';
import type { CommentKind } from '../commands/comment.js';
import { closingRefs } from '@platform/integrations/contract/change-body.js';
import { hasMention } from './mention.js';
import { covers, withoutCitations } from './spec-refs.js';
import { CHAT_ACTIONS, isChatAction } from './catalog/chat.js';

// The actions an agent can ask the supervisor for (#257): everything that
// changes something outside the agent's own checkout goes through one of
// these. Each is validated here, against its input schema and against the
// run's scope, before anything happens — the rules the prompts used to ask
// the model to follow ("amend, never a new commit", "never write @handle",
// "only the threads listed") are checked in code instead. What an action
// does is executors.ts's business.

// A slice of a plan (tasks.set): its title, in one line, and its detail
// (#1002): what it covers, its acceptance criteria and what it touches, and
// the positions (from 1) of the slices before it that it needs.
// Neither cites the spec (#1355, spec-refs.ts): `covers` has its requirements.
const sliceTitle = withoutCitations(
  z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((s) => !s.includes('\n'), { message: 'un título por slice, en una línea' })
    .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre' }),
);

const plannedSlice = z.object({
  title: sliceTitle,
  body: withoutCitations(
    z
      .string()
      .trim()
      .min(1)
      .max(6000)
      .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre' }),
  ).describe('El detalle, en Markdown, que se entiende sin el spec: qué hace, sus criterios de aceptación, los archivos o zonas que toca y sus pruebas'),
  dependsOn: z.array(z.number().int().min(1)).max(30).default([]).describe('Las slices anteriores de las que depende, por su número desde 1'),
  covers: covers.optional(),
});

// A thread the run attends: the id of its first comment, which is what the
// agent sees and names, and the GraphQL id resolving it needs.
export interface ScopeThread {
  commentId: number;
  threadId: string;
}

// What one run may do, set by the supervisor when it starts the run — never
// by the model.
export interface RunScope {
  // The PR the run works on; none yet for one that opens it (pr.create).
  prNumber?: number;
  // The branch a push goes to; without it there is no git.push.
  headRef?: string;
  // The commit the run started from.
  startSha?: string;
  // What a push may be (default 'amend'):
  //   amend         one commit that replaces the one it started from
  //   branch        the run's own branch: whatever it built on baseSha,
  //                 leased on what the branch had on origin when it started
  //                 (remoteSha; null: it didn't exist)
  //   fast-forward  new commits on top of the one it started from, never
  //                 rewriting what people already review
  push?: { mode: 'amend' } | { mode: 'branch'; baseSha: string; remoteSha: string | null } | { mode: 'fast-forward' };
  // The trailer every commit it pushes carries, `Ronin-Run: <id>`: in
  // personal mode (#503), where the account is the dev's, it's what tells
  // ronin's commits from the dev's (docs/INTEGRATIONS.md §5).
  trailer?: string;
  // The PR a run may open (pr.create), with what ronin decides about it:
  // its base, whether it's a draft and who it's assigned to. Its body
  // closes no issue: the PR of a work's task gets, from ronin, the line
  // that ties it to its work (#501, B4).
  pr?: { base: string; draft: boolean; assignee?: string };
  // The issue a run may comment on or edit (issue.comment,
  // issue.update-body): its whole body, or only what it adds at the end.
  // Its number on GitHub; null for a work of another tracker (#501, B6a),
  // which the run's tools comment on (RunTools.comment).
  issue?: { number: number | null; body?: 'replace' | 'append' };
  // New issues a person asked for in the run's mentions or comments
  // (#458): how many at most, and the issue the PR is for, whose Linear
  // project they get.
  newIssues?: { max: number };
  threads: ScopeThread[];
  // The comments that asked for the run: a review comment is answered in
  // its thread (pr.reply), a general one or a review's own text with
  // pr.comment.
  triggers: Array<{ id: number; kind: CommentKind }>;
  allowed: ActionName[];
  // A session of the chat with ronin (#1081): only it sees and asks for
  // CHAT_ACTIONS, which the API runs or leaves as a card. A run never does.
  chat?: true;
}

export class ActionRefused extends Error {}

// An action that doesn't exist, or that this run can't use: not one given wrong.
export class ActionNotAllowed extends ActionRefused {}

const prNumberOf = (scope: RunScope): number => {
  if (scope.prNumber === undefined) throw new ActionRefused('esta corrida no tiene un PR');
  return scope.prNumber;
};
export { prNumberOf };

export { hasMention };

const body = z
  .string()
  .trim()
  .min(1)
  .max(4_000)
  .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' });

const commentId = z.number().int().positive();

export const ACTIONS = {
  'pr.reply': {
    summary: 'Responde dentro del hilo de review de un comentario listado.',
    input: z.object({ commentId: commentId.describe('El id del comentario al que respondes'), body: body.describe('La respuesta, en Markdown') }),
  },
  'pr.comment': {
    summary: 'Deja un comentario general en el PR.',
    input: z.object({ body: body.describe('El comentario, en Markdown') }),
  },
  'pr.resolve-thread': {
    summary: 'Resuelve el hilo de un comentario listado. Solo si cambiaste código por ese hilo.',
    input: z.object({ commentId: commentId.describe('El id del primer comentario del hilo') }),
  },
  'pr.update-body': {
    summary:
      'Reemplaza la descripción del PR. Tiene que conservar igual la primera línea que puso ronin (la referencia al issue, como "Closes #N" o "Parte de #N") y todo desde la línea "<!-- ronin:help -->".',
    input: z.object({
      body: z
        .string()
        .trim()
        .min(1)
        .max(60_000)
        .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' })
        .describe('La descripción completa, en Markdown'),
    }),
  },
  'pr.create': {
    summary: 'Abre el PR de la rama que subiste con git.push. La base, si es borrador y a quién se asigna los decide ronin.',
    input: z.object({
      title: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre' })
        .describe('El título del PR'),
      body: z
        .string()
        .trim()
        .min(1)
        .max(60_000)
        .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' })
        .describe('La descripción, en Markdown'),
    }),
  },
  'issue.comment': {
    summary: 'Comenta en el issue de esta corrida.',
    input: z.object({ body: body.describe('El comentario, en Markdown') }),
  },
  'issue.update-body': {
    summary: 'Cambia la descripción del issue de esta corrida: la reemplaza entera o le agrega texto al final, según lo que la corrida permita.',
    input: z.object({
      body: z
        .string()
        .trim()
        .min(1)
        .max(60_000)
        .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' })
        .describe('La descripción entera, o lo que se agrega al final'),
    }),
  },
  'issue.create': {
    summary:
      'Abre un issue nuevo que una persona pidió en una mención o un comentario de esta corrida. ronin le agrega al final de qué PR y de qué comentario salió.',
    input: z.object({
      title: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre' })
        .describe('El título del issue'),
      body: z
        .string()
        .trim()
        .min(1)
        .max(60_000)
        .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' })
        .describe('La descripción, en Markdown'),
      fromCommentId: commentId.optional().describe('El id del comentario que lo pidió; si la corrida atiende uno solo, no hace falta'),
      assignRonin: z.boolean().default(false).describe('Asignarlo a ronin, que empieza a trabajarlo: solo si el pedido lo dice explícitamente'),
    }),
  },
  'issue.search': {
    summary:
      'Busca issues en el tracker del workspace (GitHub Issues, Linear o JIRA) por palabras o por su clave: su clave, su título, su estado y su enlace. Solo lee.',
    input: z.object({ query: z.string().trim().min(2).max(200).describe('Las palabras clave, o la clave de un issue') }),
  },
  'git.push': {
    summary:
      'Sube el checkout a la rama de la corrida, sin cambios sin commitear. Según la corrida: un amend del commit con el que empezaste, tu propia rama sobre su base, o commits nuevos encima del que empezaste.',
    input: z.object({}),
  },
  'services.up': {
    summary:
      'Levanta servicios del compose del repo (el de la rama base) para tus tests, como una base de datos: devuelve en qué puerto de localhost quedó cada puerto de cada servicio. Siguen arriba hasta que termina la corrida.',
    input: z.object({ services: z.array(z.string().min(1)).min(1).describe('Los nombres de los servicios, como en el compose') }),
  },
  'services.run': {
    summary:
      'Corre un comando dentro de un servicio del compose del repo (el de la rama base), con tu checkout montado donde el compose monta el repo: para tests que necesitan las herramientas de ese contenedor. Devuelve el código de salida y el final de la salida. Corta a los 9 minutos.',
    input: z.object({
      service: z.string().min(1).describe('El servicio, como en el compose'),
      command: z.string().min(1).max(4_000).describe('El comando, para sh -c'),
    }),
  },
  'app.exec': {
    summary:
      'Corre un comando en un servicio del stack de la app que ronin levantó para esta corrida, como psql en su base de datos: en el contenedor que ya corre, o con oneOff en uno nuevo del servicio (compose run --rm), para tests que necesitan sus herramientas. Devuelve el código de salida y el final de la salida. Corta a los 9 minutos.',
    input: z.object({
      service: z.string().min(1).describe('El servicio, como en el compose de la app'),
      command: z.string().min(1).max(4_000).describe('El comando, para sh -c'),
      oneOff: z.boolean().default(false).describe('En un contenedor nuevo del servicio en vez del que corre'),
      stdin: z
        .string()
        .max(512 * 1024)
        .optional()
        .describe('Lo que el comando lee de su entrada, como un script SQL para psql: con --stdin-file <ruta>, sin comillas que escapar'),
    }),
  },
  'app.up': {
    summary:
      'Prueba el `ronin.app.json` de tu carpeta de salida: ronin lo valida, levanta la app con él, la comprueba y te dice cómo terminó, con el error y el final de los logs. Tarda minutos: con status "running" sigue levantando, y llamarla otra vez espera esa misma prueba, sin empezar otra.',
    input: z.object({}),
  },
  'knowledge.show': {
    summary:
      'Muestra la bitácora: sin argumentos, el índice de la del repo y de las apps que toca el PR, y qué otras hay; con bitacora, el índice de esa; con bitacora e ids, el detalle de esas entradas.',
    input: z.object({
      bitacora: z.string().trim().min(1).max(80).optional().describe('"repo", o el nombre de una app'),
      ids: z.array(z.string().trim().min(1).max(10)).max(40).default([]).describe('Las entradas de las que quieres el detalle, p. ej. ["Z2", "T1"]'),
    }),
  },
  'knowledge.learn': {
    summary: 'Guarda en una bitácora lo que aprendiste y qué entradas te sirvieron. Lo que no tiene la forma que pide se descarta.',
    input: z.object({
      bitacora: z.string().trim().min(1).max(80).describe('"repo" para lo que no es de una app, o el nombre de la app'),
      usadas: z.array(z.string()).max(40).default([]).describe('Los ids de las entradas que te sirvieron'),
      zonas: z
        .array(z.record(z.string(), z.unknown()))
        .max(10)
        .default([])
        .describe('{"id"?, "nombre", "resumen", "archivos": [...], "conecta": [...], "tests"?}'),
      pantallas: z
        .array(z.record(z.string(), z.unknown()))
        .max(10)
        .default([])
        .describe('Solo en la de una app: {"id"?, "ruta", "nombre", "componentes", "endpoints", "entidades", "archivos"}'),
      trampas: z.array(z.record(z.string(), z.unknown())).max(10).default([]).describe('{"id"?, "texto", "archivos": [...]}'),
      borrar: z.array(z.string()).max(20).default([]).describe('Los ids de las entradas que resultaron estar mal'),
    }),
  },
  'finding.confirm': {
    summary:
      'Muestra ya un hallazgo confirmado de la review, sin esperar a que termines: ronin lo valida como los de tu salida. Va igual en la salida final, que manda: uno que no esté ahí se retira.',
    input: z.object({
      finding: z.record(z.string(), z.unknown()).describe('El hallazgo, con la misma forma que uno de "findings" en tu salida'),
    }),
  },
  'tasks.set': {
    summary:
      'Deja las slices del plan de esta corrida, en el orden en que se implementan, cada una con su detalle: ronin las guarda y las muestra en el issue. Llamarla otra vez las reemplaza.',
    input: z.object({
      slices: z
        .array(z.union([sliceTitle, plannedSlice]).transform((s) => (typeof s === 'string' ? { title: s, body: null, dependsOn: [] } : s)))
        .min(1)
        .max(30)
        .superRefine((slices, ctx) => {
          // A slice that failed its own checks comes as it was given: only the rest is looked at.
          for (const [i, slice] of slices.entries()) {
            if (Array.isArray(slice.dependsOn) && slice.dependsOn.some((n) => n > i))
              ctx.addIssue({ code: 'custom', path: [i, 'dependsOn'], message: 'una slice depende solo de las anteriores' });
          }
        })
        .describe('Cada slice, en orden: su título, o su título con su detalle y las slices de las que depende'),
    }),
  },
  'work.propose': {
    summary:
      'Deja la propuesta técnica del trabajo antes de escribir código: lo que vas a tocar. ronin calcula con ella el alcance y después la compara con el diff. Llamarla otra vez la reemplaza; con cambios en el checkout se rechaza.',
    input: z.object({
      files: z
        .array(z.string().trim().min(1).max(300))
        .max(200)
        .default([])
        .describe(
          'Cada archivo que vas a cambiar o crear, sin los tests: también los tipos, contratos, servicios y clientes que el cambio arrastra; rutas relativas a la raíz',
        ),
      creates: z
        .object({
          screen: z.boolean().default(false).describe('Una pantalla que no existe'),
          route: z.boolean().default(false).describe('Una ruta nueva'),
          endpoint: z.boolean().default(false).describe('Un endpoint nuevo; agregar un parámetro a uno que existe no cuenta'),
        })
        .default({ screen: false, route: false, endpoint: false }),
      schema: z.boolean().default(false).describe('Si cambia el esquema de la base: una tabla, una columna, una migración'),
      dependencies: z.array(z.string().trim().min(1).max(200)).max(50).default([]).describe('Cada paquete nuevo'),
      integrations: z.array(z.string().trim().min(1).max(200)).max(20).default([]).describe('Cada sistema externo cuya comunicación cambia'),
      approach: z.string().trim().max(1_000).default('').describe('En una oración, la solución que elegiste'),
      found: z.boolean().default(true).describe('false si no encontraste dónde va el cambio'),
    }),
  },
  'result.report': {
    summary: 'Reporta el resultado de la corrida. Es lo último que haces.',
    input: z.object({
      threads: z
        .array(
          z.object({
            commentId,
            changed: z.boolean().describe('Si cambiaste código por este hilo'),
            reply: z.string().trim().min(1).max(4_000).describe('Lo que respondiste en el hilo'),
          }),
        )
        .default([])
        .describe('Uno por hilo listado, si la corrida atiende hilos'),
      summary: z.string().trim().min(1).max(2_000).describe('Una o dos líneas, en español'),
      status: z.enum(['done', 'needs-info']).optional().describe('Si la corrida lo pide: done si terminaste, needs-info si te detuviste a preguntar'),
      // What a run that stops (needs-info) leaves for a person (#1189): kept
      // in ronin's block, never as a comment on the issue.
      waitingFor: z
        .enum(['answer', 'task'])
        .optional()
        .describe(
          'Con needs-info: answer si falta que una persona responda; task si falta que una persona haga algo que tú no puedes (qué y dónde, en summary)',
        ),
      questions: z
        .array(
          z.object({
            text: z.string().trim().min(1).max(1_000).describe('La pregunta, en español y en palabras simples, con una frase de por qué importa'),
            options: z
              .array(z.string().trim().min(1).max(200))
              .max(4)
              .default([])
              .describe('De dos a cuatro respuestas cortas que una persona podría elegir tal cual'),
          }),
        )
        .max(5)
        .optional()
        .describe('Con needs-info y waitingFor answer: las preguntas para una persona'),
      // What became of each finding of ronin's internal review (#1244): what
      // wasn't fixed or dismissed stays open on the pull request for a person.
      findings: z
        .array(
          z.object({
            n: z.number().int().min(1).describe('El número del hallazgo en la lista de la corrida'),
            outcome: z
              .enum(['fixed', 'dismissed', 'decided', 'open'])
              .describe(
                'fixed: lo arreglaste; dismissed: no ocurre, o nadie lo querría distinto; decided: elegiste algo que una persona podría querer distinto; open: queda para una persona',
              ),
            note: z.string().trim().max(400).optional().describe('Con decided u open: qué elegiste o qué falta, y por qué, en una o dos frases'),
            path: z.string().trim().min(1).max(500).optional().describe('Con decided u open: el archivo donde queda, en el commit que subiste'),
            line: z.number().int().min(1).optional().describe('Con decided u open: su línea en ese commit'),
          }),
        )
        .max(50)
        .optional()
        .describe('Con hallazgos de la review interna: uno por hallazgo de la lista'),
    }),
  },
  ...CHAT_ACTIONS,
} as const;

export type ActionName = keyof typeof ACTIONS;
export type ActionInput<A extends ActionName> = z.infer<(typeof ACTIONS)[A]['input']>;

export function isActionName(name: string): name is ActionName {
  return Object.hasOwn(ACTIONS, name);
}

// The schema in JSON Schema, for the CLI's listing and its --help: what the
// agent sends (io: 'input'), before any transform, which JSON Schema can't
// say (tasks.set's slices, #1056).
export function describeActions(scope: RunScope): Array<{ name: ActionName; summary: string; inputSchema: unknown }> {
  return scope.allowed
    .filter((name) => scope.chat || !isChatAction(name))
    .map((name) => ({ name, summary: ACTIONS[name].summary, inputSchema: z.toJSONSchema(ACTIONS[name].input, { io: 'input' }) }));
}

// What git says about the run's checkout, for git.push's rule.
export interface CheckoutState {
  head: string;
  parentOfHead: string | null;
  parentOfStart: string | null;
  dirty: boolean;
  // Whether HEAD has, in its history, the base its branch was built on
  // (push mode 'branch') and the commit the run started from.
  onBase: boolean;
  onStart: boolean;
}

export type ValidAction = { [A in ActionName]: { name: A; input: ActionInput<A> } }[ActionName];

// Throws ActionRefused with the reason the agent gets back. Pure but for
// `checkout`, which only git.push needs.
export async function validateAction(scope: RunScope, name: string, raw: unknown, checkout?: () => Promise<CheckoutState>): Promise<ValidAction> {
  if (!isActionName(name)) throw new ActionNotAllowed(`no existe la acción "${name}"`);
  if (!scope.allowed.includes(name) || (isChatAction(name) && !scope.chat)) throw new ActionNotAllowed(`esta corrida no puede usar "${name}"`);
  const parsed = ACTIONS[name].input.safeParse(raw ?? {});
  if (!parsed.success) throw new ActionRefused(parsed.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; '));
  const action = { name, input: parsed.data } as ValidAction;

  const isThread = (id: number) => scope.threads.some((t) => t.commentId === id);
  if (action.name === 'pr.reply') {
    const id = action.input.commentId;
    if (!isThread(id) && !scope.triggers.some((t) => t.id === id && (t.kind === 'review' || t.kind === 'command'))) {
      throw new ActionRefused(`el comentario ${id} no es de los que esta corrida atiende`);
    }
  }
  if (action.name === 'pr.resolve-thread' && !isThread(action.input.commentId)) {
    throw new ActionRefused(`el comentario ${action.input.commentId} no abre ninguno de los hilos que esta corrida atiende`);
  }
  if (action.name === 'git.push') {
    if (!scope.headRef || !scope.startSha || !checkout) throw new ActionRefused('esta corrida no tiene rama a la que subir');
    const state = await checkout();
    const mode = scope.push?.mode ?? 'amend';
    if (state.dirty)
      throw new ActionRefused(mode === 'amend' ? 'hay cambios sin commitear: haz el amend primero' : 'hay cambios sin commitear: haz el commit primero');
    if (state.head === scope.startSha) throw new ActionRefused('no hay nada que subir: el commit es el mismo con el que empezaste');
    if (mode === 'amend' && state.parentOfHead !== state.parentOfStart)
      throw new ActionRefused('el commit tiene que ser un amend del commit con el que empezaste (git commit --amend), no uno nuevo');
    if (mode === 'branch' && !state.onBase) throw new ActionRefused('la rama tiene que salir de su base: no la rebases sobre otra cosa');
    if (mode === 'fast-forward' && !state.onStart) throw new ActionRefused('solo commits nuevos encima del que empezaste: nunca amend, rebase ni force-push');
  }
  if (action.name === 'pr.create') {
    if (!scope.pr || !scope.headRef) throw new ActionRefused('esta corrida no abre un PR');
    // ronin puts the line that ties it to its issue, which the issues
    // integration gives: a body of the agent's closes none.
    const refs = closingRefs(action.input.body);
    if (refs.length > 0) {
      throw new ActionRefused(`la descripción no cierra issues: saca "${refs.join('", "')}" (ronin pone en la primera línea la referencia al issue)`);
    }
  }
  if ((action.name === 'issue.comment' || action.name === 'issue.update-body') && !scope.issue) throw new ActionRefused('esta corrida no tiene un issue');
  if (action.name === 'issue.create') {
    if (!scope.newIssues) throw new ActionRefused('esta corrida no abre issues');
    const from = action.input.fromCommentId;
    if (from !== undefined && !scope.triggers.some((t) => t.id === from))
      throw new ActionRefused(`el comentario ${from} no es de los que pidieron esta corrida`);
    if (from === undefined && scope.triggers.length > 1)
      throw new ActionRefused(`di con fromCommentId qué comentario lo pidió: ${scope.triggers.map((t) => t.id).join(', ')}`);
  }
  if (action.name === 'issue.update-body' && !scope.issue?.body) throw new ActionRefused('esta corrida no puede cambiar la descripción del issue');
  return action;
}
