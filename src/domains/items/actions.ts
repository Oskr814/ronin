import { branchIdOf } from '../slices/stack.js';
import { appsTouched } from '../product-app/manifest.js';
import { config, LABEL_AUTO_MERGE, LABEL_DIRECT_ISSUE, LABEL_MANAGED } from '@platform/config/config.js';
import { addIssueLabels } from '@platform/github/github.js';
import { modelWrites, type ClosedAs, type WorkTarget } from '@domains/model/writes.js';
import { InvalidMoveError } from '@domains/work/states.js';
import { unblockStuckWrites } from '@domains/model/stuck-writes.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '../access/http.js';
import { refIssue, refNumbers, stuckScope, type ItemDetail, type ItemRef } from './detail.js';
import type { RepoGithub } from './github.js';
import { closeIssue, commentOnIssue, rerunFailedChecks, type Posted } from '@platform/github/github-as-user.js';
import { DomainError } from '@platform/errors.js';
import { getDb } from '@platform/db/db.js';
import { createCommand, finishCommand, noteCommand, startCommand, type Command } from '@platform/commands/store.js';
import { launchConflictsWorker, setAutoMerge } from '../commands/index.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { clearInternalReviewFailure } from '@platform/state/local-state.js';
import type { Wake } from './decision.js';
import { launchPreviewWorker } from '../previews/index.js';
import { install } from '@platform/config/reach.js';

// What can be asked of ronin from an item's page (#85). Each action is a
// command that already exists on GitHub, and the dashboard writes it as
// whoever is logged in (#93): "@ronin-agent /resolve-conflicts" on the PR,
// with their GitHub token. From there it's a comment like any other — its
// webhook, the mention handler, the worker that answers it — and GitHub
// shows who asked.
//
// Some go straight to ronin instead (#446), when there's a database: they're
// kept as a command (commands/store.ts) and their worker starts without
// waiting for GitHub. Nothing is written on the issue or the PR; ronin's
// answers are on the item's page.
//
// An issue ronin doesn't manage yet can be delegated to it: its work,
// ready in the model, which the tick starts (discoverDelegatedIssues) and,
// if what's asked isn't clear, asks on the issue before touching code
// (B5c: in every mode, as personal mode did since #503). Or a /spike first,
// on one of the repo's apps, a /spec that turns it into a spec in a draft
// PR, or an /explore with the issue as its focus (#376). A work of ronin's
// is closed in the model, as done or discarded, and the tracker reflects
// it; any other open issue, on GitHub as the person, as not planned. Either
// with its reason as a comment first, where the dashboard comments.

export type ActionId =
  | 'resolve-conflicts'
  | 'preview'
  | 'preview-stop'
  | 'auto-merge-on'
  | 'auto-merge-off'
  | 'unblock'
  | 'assign'
  | 'spike'
  | 'spec'
  | 'prototype'
  | 'explore'
  | 'close-issue'
  | 'finish-work'
  | 'discard-work'
  | 'rerun-checks'
  | 'internal-review'
  | 'retry-writes'
  | 'discard-writes'
  | 'live-edit'
  | 'spec-stop'
  | 'spec-pr';

export interface ActionView {
  id: ActionId;
  label: string;
  // How it's written on GitHub, to recognize it.
  command: string;
  help: string;
  // The issue or PR it acts on and comments on: an issue's actions on its PR
  // go to the PR. None for what's done to a work of another tracker (B5c),
  // which has no number.
  target?: number;
  // Whether it takes words: what to prepare for a preview, the answer that unblocks an issue.
  text?: { required: boolean; label: string; placeholder: string };
  // The app it runs on, one of the repo's ronin.app.json: `{app}` in the preview stands for it.
  apps?: string[];
  // The repo it's done in, when there's a choice: an issue of another
  // tracker whose workspace has several (#699). The first, the item's.
  repos?: string[];
  // The one picked to start with, and why, next to it in the list: for a
  // preview, the one up now or the only app the PR changes.
  app?: string;
  appNote?: string;
  // The one that fits what the item is waiting for.
  primary?: boolean;
  // The comment that will be left, shown before it's sent; with text, `…` stands for it.
  preview: string;
  // Asked straight to ronin, without a comment on GitHub (#446).
  direct?: boolean;
  // Opens a page instead of asking ronin anything: a live edit session
  // (#752), which the dashboard opens itself (POST /api/live).
  // A spec's conversation (#772): asked for (POST /api/spec) or stopped.
  opens?: 'live' | 'spec' | 'spec-stop' | 'spec-pr';
}

// The actions that go straight to ronin, with a database to keep them.
const DIRECT: ReadonlySet<ActionId> = new Set([
  'preview',
  'preview-stop',
  'resolve-conflicts',
  'auto-merge-on',
  'auto-merge-off',
  'unblock',
  'spike',
  'spec',
  'prototype',
  'explore',
  'internal-review',
  'retry-writes',
  'discard-writes',
]);
const isDirect = (id: ActionId) => DIRECT.has(id) && getDb() !== null;

// What personal mode (#503) doesn't offer: what needs a server
// (explorations, prototypes), a spec, which goes on in comments and by
// assignment, and auto-merge, which waits for an approval the dev can't give
// their own PR. Previews it does offer since #596, on the dev's 127.0.0.1.
const ONLY_EVERYTHING: ReadonlySet<ActionId> = new Set(['spec', 'prototype', 'explore']);
const NOT_OWN_ACCOUNT: ReadonlySet<ActionId> = new Set(['auto-merge-on', 'auto-merge-off']);
// What the installation doesn't offer (#617): taking only what's delegated,
// a spec, a prototype or an exploration; with the dev's own account, auto-merge.
const offered = (id: ActionId) => !(install().takes === 'delegated' && ONLY_EVERYTHING.has(id)) && !(install().ownAccount && NOT_OWN_ACCOUNT.has(id));

const MAX_TEXT = 4000;

// `paths`: each app's folder, to tell which one a PR changes.
export function listActions(
  ref: ItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  login: string,
  apps: string[] = [],
  paths: Record<string, string> = {},
): ActionView[] {
  return withSpec(baseActions(ref, gh, detail, login, apps, paths), ref, gh);
}

// The issue as its spec is named (#772): a GitHub issue's number, or a work's key in lowercase.
export function specIssueOf(ref: ItemRef): string | null {
  if (ref.kind === 'issue') return String(ref.number);

  return ref.kind === 'work' ? branchIdOf(ref.key) : null;
}

// «Pedir un spec» opens its conversation in the issue (#772), and while
// one is going on the issue offers to stop it instead: neither asking for
// another nor delegating it.
function withSpec(actions: ActionView[], ref: ItemRef, gh: RepoGithub | undefined): ActionView[] {
  const issue = specIssueOf(ref);
  const open = issue !== null ? gh?.specs?.find((s) => s.issue === issue) : undefined;
  if (!open)
    return actions.map((a) => {
      if (a.id !== 'spec') return a;
      const { direct: _, command: _c, ...rest } = a;

      return {
        ...rest,
        command: 'pedir un spec',
        opens: 'spec' as const,
        help: 'ronin analiza el issue y el código, y conversa contigo aquí mientras escribe el spec, que ves como borrador en Archivos. Abres el pull request cuando quieras; termina al mergearlo.',
        text: {
          required: false,
          label: 'Por dónde empezar (opcional)',
          placeholder: 'Por ejemplo: me preocupa que la aplicación móvil calcula el total por su cuenta',
        },
      };
    });

  const kept = actions.filter((a) => a.id !== 'spec' && a.id !== 'assign');
  // Its pull request, once there's a draft and nobody asked for it yet; with
  // it open, the issue is like any with its pull request, and its spec ends
  // when it's merged.
  const pr: ActionView[] =
    open.prNumber === null && open.prState === null && open.drafted
      ? [
          {
            id: 'spec-pr',
            label: 'Abrir el pull request',
            command: 'abrir el pull request',
            opens: 'spec-pr',
            help: 'ronin revisa el spec (que cada requisito lo cubra un pull request, y lo lee alguien que lo va a implementar) y abre un pull request draft con el spec como está. Si algo pide una decisión, te lo pregunta antes. La conversación sigue: lo que cambie después va en un commit nuevo.',
            preview: '',
          },
        ]
      : [];
  const stop: ActionView = {
    id: 'spec-stop',
    label: 'Detener el spec',
    command: 'detener el spec',
    opens: 'spec-stop',
    help: `Borra el borrador y el issue vuelve a quedar sin tomar. La conversación que pidió ${open.requestedBy} queda en el issue.`,
    preview: '',
  };
  const closing = kept.findIndex((a) => CLOSES_ITEM.has(a.id));

  const added = open.prNumber === null ? [...pr, stop] : [];

  return closing < 0 ? [...kept, ...added] : [...kept.slice(0, closing), ...added, ...kept.slice(closing)];
}

const CLOSES_ITEM: ReadonlySet<ActionId> = new Set(['close-issue', 'finish-work', 'discard-work']);

function baseActions(
  ref: ItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  login: string,
  apps: string[] = [],
  paths: Record<string, string> = {},
): ActionView[] {
  const actions: Array<Omit<ActionView, 'preview'>> = [];
  const prNumber = ref.kind === 'pr' ? ref.number : ref.pr;
  const pr = prNumber !== undefined ? gh?.prs.find((p) => p.number === prNumber) : undefined;
  const prDoc = detail?.pr;
  if (pr && prNumber !== undefined) {
    const on = ref.kind !== 'pr' ? ` en #${prNumber}` : '';
    const conflicting = prDoc?.mergeable === 'CONFLICTING';
    actions.push({
      id: 'resolve-conflicts',
      label: `Resolver conflictos${on}`,
      command: '/resolve-conflicts',
      target: prNumber,
      primary: conflicting,
      help: conflicting
        ? `Trae ${pr.baseRefName} al pull request y resuelve lo que git no pudo.`
        : `No tiene conflictos con ${pr.baseRefName}: solo lo pone al día.`,
    });
    // CI that failed for something outside the code (the Actions minutes, a flaky runner): run it again.
    const failed = pr.checks.filter((c) => c.outcome === 'failed').length;
    if (failed > 0) {
      actions.push({
        id: 'rerun-checks',
        label: `Relanzar los checks fallidos${on}`,
        command: 'Re-run failed jobs',
        target: prNumber,
        help: `GitHub vuelve a correr ${failed === 1 ? 'el job que falló' : 'los jobs que fallaron'}, sin cambiar el código. Para cuando el CI falló por algo de afuera: los minutos de Actions, un runner caído.`,
      });
    }
    if (detail?.internalReviewFailed) {
      actions.push({
        id: 'internal-review',
        label: `Pedir la review interna${on}`,
        command: 'review interna',
        target: prNumber,
        primary: true,
        help: 'No corrió en el último commit: falló. ronin la vuelve a correr en cuanto retoma el issue, y arregla lo que encuentre antes del merge.',
      });
    }
    const preview = gh?.previews.find((p) => p.prNumber === prNumber);
    // With several apps, which one: the one up now, or the only one the PR changes.
    const touched = apps.length > 1 && prDoc?.files ? appsTouched(Object.fromEntries(apps.map((a) => [a, { path: paths[a] ?? '' }])), prDoc.files) : [];
    const up = preview && apps.includes(preview.appName) ? preview.appName : undefined;
    const pick = up ? { app: up, appNote: 'arriba ahora' } : touched.length === 1 ? { app: touched[0], appNote: 'la que cambia el pull request' } : {};
    actions.push({
      id: 'preview',
      label: `${preview ? 'Actualizar la preview' : 'Levantar una preview'}${on}`,
      command: '/preview',
      target: prNumber,
      ...(apps.length > 1 ? { apps, ...pick } : {}),
      help: preview ? 'La vuelve a levantar con el código de ahora.' : 'Con los datos que piden los pasos de prueba del pull request.',
      text: {
        required: false,
        label: 'Qué preparar, además de los pasos de prueba (opcional)',
        placeholder: 'Por ejemplo: un cliente con más de 10 pedidos creados',
      },
    });
    // A live edit session on it (#752), once it's up and ready, and if
    // nobody has one open.
    if (preview && !preview.preparing && !preview.updating && !preview.live && getDb())
      actions.push({
        id: 'live-edit',
        label: `Editar en vivo${on}`,
        command: 'editar en vivo',
        target: prNumber,
        opens: 'live',
        help: 'Abre la preview con el chat de ronin: pides cambios y los ves enseguida; se aplican juntos al finalizar.',
      });
    if (preview)
      actions.push({
        id: 'preview-stop',
        label: `Bajar la preview${on}`,
        command: '/preview stop',
        target: prNumber,
        help: `${preview.appName}, arriba ahora.`,
      });
    const autoMerge = prDoc?.labels.includes(LABEL_AUTO_MERGE);
    actions.push(
      autoMerge
        ? {
            id: 'auto-merge-off',
            label: `Desactivar el auto-merge${on}`,
            command: '/auto-merge off',
            target: prNumber,
            help: 'Saca el label: el pull request espera a que alguien lo mergee.',
          }
        : {
            id: 'auto-merge-on',
            label: `Activar el auto-merge${on}`,
            command: '/auto-merge',
            target: prNumber,
            help: 'Se mergea solo cuando esté aprobado y con los checks en verde.',
          },
    );
  }
  // A work of another tracker (#501, B5b): its PR's, and what the model
  // does with it (B5c). Without a comment: the dashboard doesn't comment
  // there until each person connects their account (#617).
  if (ref.kind === 'work') {
    if (ref.pending) return finished(pendingActions(ref.pending.repos, detail?.work?.tracker ?? 'el tracker', apps));
    const work = gh?.issues.find((i) => i.id === ref.id);
    if (!work) return finished(actions);
    const tracker = detail?.work?.tracker ?? 'el tracker';
    // Nobody delegated it yet: as one the model doesn't have (#699), in its repo.
    if (work.undelegated && ref.pr === undefined) actions.push(...pendingActions([], tracker, apps));
    actions.unshift(...stuckActions(detail, ref.pr, ''));
    if (work.status === 'blocked')
      actions.unshift({ ...unblockAction(undefined), help: 'ronin lo retoma enseguida. Si hacía falta una respuesta, déjala antes en el issue.' });
    actions.push(...closeWorkActions(work, undefined, tracker, ref.pr));
    return finished(actions);
  }
  const issue = ref.kind === 'issue' ? gh?.issues.find((i) => i.number === ref.number) : undefined;
  const open = ref.kind === 'issue' ? gh?.openIssues.find((i) => i.number === ref.number) : undefined;
  if (open && !issue && !open.labels.includes(LABEL_MANAGED)) {
    const before: Array<Omit<ActionView, 'preview'>> = [
      {
        id: 'assign',
        // Delegated in the model (B5c), in every mode: the tracker shows it.
        label: 'Delegar a ronin',
        command: 'delegar',
        target: ref.number,
        primary: true,
        help: 'Lo toma enseguida: lee el issue con sus comentarios y, si no queda claro qué hacer, pregunta en el issue antes de tocar código. Si queda claro, abre un pull request.',
        text: {
          required: false,
          label: 'Contexto para ronin (opcional): queda como comentario tuyo antes de delegarlo',
          placeholder: 'Por ejemplo: el caso que falla es con un cliente sin pedidos',
        },
      },
    ];
    if (apps.length) {
      before.push({
        id: 'spike',
        label: 'Investigar (spike)',
        command: '/spike',
        target: ref.number,
        apps,
        help: 'Investiga en solo lectura y agrega una sección de contexto al issue. No lo toma ni abre un pull request.',
        text: { required: false, label: 'Qué investigar (opcional)', placeholder: 'Por ejemplo: de dónde sale el total del checkout' },
      });
      before.push({
        id: 'spec',
        label: 'Pedir un spec',
        command: '/spec',
        target: ref.number,
        apps,
        help: 'Lo convierte en un spec: investiga, pregunta en el issue lo que falte y abre un pull request draft con el spec. Lo implementa cuando marcas el pull request ready for review.',
        text: { required: false, label: 'Qué tener en cuenta (opcional)', placeholder: 'Por ejemplo: que se pueda hacer en varias entregas' },
      });
      before.push({
        id: 'prototype',
        label: 'Prototipar',
        command: '/prototype',
        target: ref.number,
        apps,
        help: 'Levanta la aplicación, aplica un cambio borrador con lo que pide el issue y deja en el issue las capturas del antes y el después, con el diff. No lo toma ni abre rama ni pull request.',
        text: {
          required: false,
          label: 'Qué mostrar, además de lo que dice el issue (opcional)',
          placeholder: 'Por ejemplo: el botón arriba a la derecha, en el teléfono',
        },
      });
      before.push({
        id: 'explore',
        label: 'Explorar',
        command: '/explore',
        target: ref.number,
        apps,
        help: 'Usa la aplicación como cada rol con lo que pide el issue como foco, y deja fichas con el antes y el después en el pull request de exploración. No lo toma ni cambia el código.',
        text: { required: false, label: 'En qué fijarse, además de lo que dice el issue (opcional)', placeholder: 'Por ejemplo: sobre todo en el teléfono' },
      });
    }
    actions.unshift(...before);
  }
  // Writes about it that didn't go out (#501, §7): nothing after them goes
  // until a person decides.
  actions.unshift(...stuckActions(detail, ref.number, ' a GitHub'));
  if (issue?.status === 'blocked') actions.unshift(unblockAction(ref.number));
  // Last: the ones that end it. ronin's, in the model; any other, on GitHub.
  if (issue) actions.push(...closeWorkActions(issue, ref.number, 'GitHub', prNumber));
  else if (open) {
    actions.push({
      id: 'close-issue',
      label: 'Cerrar el issue',
      command: 'close',
      target: ref.number,
      help:
        prNumber !== undefined
          ? `Lo cierra como no planeado. El pull request #${prNumber} queda abierto: para cerrarlo también, usa Cerrar en el pull request.`
          : 'Lo cierra como no planeado. ronin deja de trabajarlo.',
      text: {
        required: false,
        label: 'Por qué (opcional): queda como comentario tuyo antes de cerrarlo',
        placeholder: 'Por ejemplo: ya no hace falta, lo cubre otro issue',
      },
    });
  }
  return finished(actions);
}

// Closing not planned what someone asked for in the portal (#739): the
// reason is no longer optional. The person gets it, and it's what ronin
// learns from: a decline without one teaches nothing.
export const NOT_PLANNED = new Set(['close-issue', 'discard-work']);
export const REASON_FOR_REQUEST = 'Escribe el motivo: le llega a quien lo pidió en el portal.';

export function askReasonForRequest(actions: ActionView[]): ActionView[] {
  return actions.map((a) =>
    NOT_PLANNED.has(a.id)
      ? { ...a, text: { required: true, label: 'Por qué: le llega a quien lo pidió en el portal', placeholder: 'Por ejemplo: ya se resolvió en otro pedido' } }
      : a,
  );
}

// Destrabar: with the person's answer where the dashboard comments (an
// issue of the repo, by its number); on a work of another tracker, without.
// Writes about it that didn't go out (#501, §7): nothing after them goes
// until a person decides. `where`: « a GitHub» for a GitHub issue or PR;
// a work of another tracker may have them on its tracker, or on its PR.
function stuckActions(detail: ItemDetail | undefined, target: number | undefined, where: string): Array<Omit<ActionView, 'preview'>> {
  const stuck = detail?.stuckWrites?.flatMap((s) => s.writes) ?? [];
  if (!stuck.length) return [];
  const them = stuck.length === 1 ? 'la escritura' : `las ${stuck.length} escrituras`;
  const at = target !== undefined ? { target } : {};

  return [
    {
      id: 'retry-writes',
      label: `Reintentar ${them}${where}`,
      command: 'outbox retry',
      ...at,
      primary: true,
      help: 'ronin las vuelve a mandar ya, y después las que esperaban detrás. Para cuando lo que falló ya se arregló: un permiso, un token, un label borrado.',
    },
    {
      id: 'discard-writes',
      label: `Descartar ${them}${where}`,
      command: 'outbox discard',
      ...at,
      help: `No se mandan: ${where ? 'GitHub' : 'el tracker'} queda como está. Las que esperaban detrás salen. Para cuando ya no hace falta, o alguien lo hizo a mano.`,
    },
  ];
}

const stuckNote = (handled: number, retry: boolean) => {
  const them = handled === 1 ? 'La escritura' : `Las ${handled} escrituras`;
  return retry ? `${them} vuelve${handled === 1 ? '' : 'n'} a salir ya.` : `${them} no se manda${handled === 1 ? '' : 'n'}.`;
};

function unblockAction(target: number | undefined): Omit<ActionView, 'preview'> {
  return {
    id: 'unblock',
    label: 'Destrabar',
    command: 'destrabar',
    ...(target !== undefined ? { target } : {}),
    primary: true,
    help: 'ronin lo retoma enseguida, con tu respuesta si hacía falta una.',
    ...(target !== undefined
      ? {
          text: {
            required: false,
            label: 'Tu respuesta (opcional: no hace falta si ya se resolvió, por ejemplo si volvió la cuota)',
            placeholder: 'Lo que hacía falta decidir o resolver',
          },
        }
      : {}),
  };
}

// Closing one of ronin's works (B5c): done, once it started, or discarded.
// `target`, the issue's number where the dashboard comments the reason.
function closeWorkActions(work: { status: string }, target: number | undefined, tracker: string, pr: number | undefined): Array<Omit<ActionView, 'preview'>> {
  const prs = pr !== undefined ? ` El pull request #${pr} queda abierto: para cerrarlo también, usa Cerrar en el pull request.` : '';
  const why =
    target !== undefined
      ? {
          text: {
            required: false,
            label: 'Por qué (opcional): queda como comentario tuyo antes de cerrarlo',
            placeholder: 'Por ejemplo: ya no hace falta, lo cubre otro issue',
          },
        }
      : {};
  return [
    // One that didn't start yet can only be discarded.
    ...(work.status !== 'other'
      ? [
          {
            id: 'finish-work' as const,
            label: 'Marcar como hecho',
            command: 'hecho',
            ...(target !== undefined ? { target } : {}),
            help: `ronin deja de trabajarlo y ${tracker} lo muestra cerrado como completado.${prs}`,
            ...why,
          },
        ]
      : []),
    {
      id: 'discard-work',
      label: 'Descartar',
      command: 'descartar',
      ...(target !== undefined ? { target } : {}),
      help: `ronin deja de trabajarlo y ${tracker} lo muestra cerrado como no planeado.${prs}`,
      ...why,
    },
  ];
}

// An issue of another tracker that ronin doesn't have yet (#699), as a
// GitHub issue nobody took: delegated, or a spec or an exploration asked,
// in the model and without a comment. `repos`: its workspace's, where it'd
// be delegated (the first one, its page's); `apps`, that one's.
function pendingActions(repos: string[], tracker: string, apps: string[]): Array<Omit<ActionView, 'preview'>> {
  const actions: Array<Omit<ActionView, 'preview'>> = [
    {
      id: 'assign',
      label: 'Delegar a ronin',
      command: 'delegar',
      primary: true,
      ...(repos.length > 1 ? { repos } : {}),
      help: `Lo toma enseguida: lee el issue con sus últimos comentarios de ${tracker} y, si no queda claro qué hacer, pregunta ahí antes de tocar código. Si queda claro, abre un pull request.`,
    },
  ];
  if (apps.length) {
    actions.push(
      {
        id: 'spec',
        label: 'Pedir un spec',
        command: '/spec',
        apps,
        help: `Lo convierte en un spec: investiga, pregunta en ${tracker} lo que falte y abre un pull request con el spec. Lo implementa cuando apruebas el pull request.`,
        text: { required: false, label: 'Qué tener en cuenta (opcional)', placeholder: 'Por ejemplo: que se pueda hacer en varias entregas' },
      },
      {
        id: 'explore',
        label: 'Explorar',
        command: '/explore',
        apps,
        help: 'Usa la aplicación como cada rol con lo que pide el issue como foco, y deja fichas con el antes y el después en el pull request de exploración. No lo toma ni cambia el código.',
        text: { required: false, label: 'En qué fijarse, además de lo que dice el issue (opcional)', placeholder: 'Por ejemplo: sobre todo en el teléfono' },
      },
    );
  }
  return actions;
}

function finished(actions: Array<Omit<ActionView, 'preview'>>): ActionView[] {
  return actions
    .filter((a) => offered(a.id))
    .map((a) => ({
      ...a,
      preview: actionComment(a, a.text ? '…' : undefined, a.apps ? '{app}' : undefined),
      // What's done to a work of another tracker goes to the model right away.
      ...(isDirect(a.id) && a.target !== undefined ? { direct: true } : {}),
    }));
}

// The comment written as the person, which the page also shows before it's
// sent: the command after the mention, and what to prepare below it (the
// /preview parser reads the lines after the command too). The answer that
// unblocks an issue is just the answer, and so is the context that goes
// with an assignment: a mention there would also be read as a request. A
// /spike, /spec or /explore takes its app and instruction on one line, as
// "Nuevo issue" writes them.
export function actionComment(action: Pick<ActionView, 'id' | 'command'>, text?: string, app?: string): string {
  if (['unblock', 'assign', 'close-issue', 'finish-work', 'discard-work'].includes(action.id)) return text ?? '';
  if (action.id === 'rerun-checks' || action.id === 'retry-writes' || action.id === 'discard-writes') return '';
  // A preview keeps what to prepare below, on its own lines.
  if (app && action.id === 'preview') return `@${config.githubLogin} ${action.command} ${app}${text ? `\n\n${text}` : ''}`;
  if (app) return `@${config.githubLogin} ${action.command} ${app}${text ? ` ${text}` : ''}`;
  return `@${config.githubLogin} ${action.command}${text ? `\n\n${text}` : ''}`;
}

// A 409: the item isn't in a state for it.
export class ActionError extends DomainError {
  constructor(message: string) {
    super(message, { status: 409 });
  }
}

// Back in the pipeline, in the model (#501, plan B, B2c): the block
// resolves with who did it, the work is in progress again, and the labels
// follow by the outbox.
async function unblockIssue(target: WorkTarget, login: string, name = `#${String(target)}`): Promise<void> {
  try {
    await modelWrites('dashboard').unblock(target, login);
  } catch (error) {
    log.error(`tablero: no se pudo destrabar ${name} en el modelo`, error);
    throw new ActionError(`No se pudo destrabar ${name}: el modelo no lo anotó. Vuelve a intentarlo.`);
  }
}

// Closed by a person (B5c): done or discarded in the model, and the tracker
// reflects it. One that didn't start yet can't be done.
async function closeWork(target: WorkTarget, as: ClosedAs, login: string, name: string): Promise<void> {
  try {
    await modelWrites('dashboard').close(target, as, login);
  } catch (error) {
    if (error instanceof InvalidMoveError)
      throw new ActionError(as === 'done' ? `${name} todavía no empezó: no se puede marcar como hecho. Se puede descartar.` : `${name} ya está cerrado.`);
    log.error(`tablero: no se pudo cerrar ${name} en el modelo`, error);
    throw new ActionError(`No se pudo cerrar ${name}: el modelo no lo anotó. Vuelve a intentarlo.`);
  }
}

export async function runAction(
  entry: RepoEntry,
  ref: ItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  session: Session,
  id: string,
  rawText?: unknown,
  post: (token: string, repo: string, number: number, body: string) => Promise<Posted> = commentOnIssue,
  apps: string[] = [],
  rawApp?: unknown,
  close: (token: string, repo: string, number: number) => Promise<{ url: string }> = closeIssue,
  wake?: Wake,
  rerun: (token: string, repo: string, prNumber: number) => Promise<{ runs: number; url: string }> = rerunFailedChecks,
): Promise<{ url?: string; command?: Command; existing?: boolean; runs?: number }> {
  const action = listActions(ref, gh, detail, session.login, apps).find((a) => a.id === id);
  if (!action || action.opens) throw new ActionError('Esa acción no está disponible para este ítem ahora.');
  let text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TEXT) : '';
  if (action.text?.required && !text) throw new ActionError('Falta el texto.');
  if (!action.text && text) throw new ActionError('Esta acción no lleva texto.');
  const app = typeof rawApp === 'string' ? rawApp : '';
  if (action.apps && !action.apps.includes(app)) throw new ActionError(`Falta la aplicación: una de ${action.apps.join(', ')}.`);
  if (action.apps && action.id !== 'preview') text = text.replace(/\s+/g, ' ');

  // A work of another tracker without a PR (#501, §7): its writes, decided right here.
  if ((action.id === 'retry-writes' || action.id === 'discard-writes') && action.target === undefined) {
    const db = getDb();
    if (!db || ref.kind !== 'work') throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    const handled = await unblockStuckWrites(db, entry.productRepo, stuckScope(ref), action.id === 'retry-writes' ? 'retry' : 'discard', session.login);
    await (wake ?? (async () => {}))(entry.productRepo, [], ['issues']).catch((error) => log.error(`tablero: no se pudo despertar ${ref.id}`, error));
    log.info(`tablero: ${session.login} ${action.id === 'retry-writes' ? 'reintentó' : 'descartó'} ${handled} escritura(s) de ${ref.id}`);
    return {};
  }
  if (action.direct && action.target !== undefined) return askRonin(entry, { ...action, target: action.target }, session.login, text, app, wake, ref);
  // What's done to a work of another tracker (B5c): no number, no comment.
  if (action.target === undefined) {
    if (ref.kind !== 'work') throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    if (action.id === 'unblock') {
      await withActiveRepo(entry, () => unblockIssue(ref.tracker, session.login, ref.key));
      log.info(`tablero: ${session.login} destrabó ${ref.id}`);
    } else if (action.id === 'finish-work' || action.id === 'discard-work') {
      await withActiveRepo(entry, () => closeWork(ref.tracker, action.id === 'finish-work' ? 'done' : 'discarded', session.login, ref.key));
      log.info(`tablero: ${session.login} cerró ${ref.id} (${action.id})`);
    } else throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    await (wake ?? (async () => {}))(entry.productRepo, [], ['issues']).catch((error) => log.error(`tablero: no se pudo despertar ${ref.id}`, error));
    return {};
  }
  const target = action.target;
  if (action.id === 'assign') {
    // The context alongside: it's on the issue before the wake, when ronin reads it.
    await Promise.all([text ? post(session.token, entry.productRepo, target, text) : null, delegateIssue(entry, target, session.login)]);
    await (wake ?? (async () => {}))(entry.productRepo, [issueResource(target)], ['assign', 'issues']).catch((error) =>
      log.error(`tablero: no se pudo despertar #${target}; lo toma el próximo tick`, error),
    );
    return {};
  }
  if (action.id === 'finish-work' || action.id === 'discard-work') {
    // The reason first, so it's on the issue when it closes.
    const posted = text ? await post(session.token, entry.productRepo, target, text) : undefined;
    await withActiveRepo(entry, () => closeWork(target, action.id === 'finish-work' ? 'done' : 'discarded', session.login, `#${target}`));
    await (wake ?? (async () => {}))(entry.productRepo, [issueResource(target)], ['issues']).catch((error) =>
      log.error(`tablero: no se pudo despertar #${target}`, error),
    );
    log.info(`tablero: ${session.login} cerró ${entry.productRepo}#${target} (${action.id})`);
    return posted ? { url: posted.url } : {};
  }
  if (action.id === 'rerun-checks') {
    const { runs, url } = await rerun(session.token, entry.productRepo, target);
    if (runs === 0) throw new ActionError('GitHub no tiene corridas fallidas de Actions en el último commit: el check que falla no es de Actions.');
    log.info(`tablero: ${session.login} relanzó ${runs} ${runs === 1 ? 'corrida' : 'corridas'} de ${entry.productRepo}#${target}`);
    return { url, runs };
  }
  if (action.id === 'close-issue') {
    // The reason first, so it's on the issue when it closes.
    if (text) await post(session.token, entry.productRepo, target, text);
    const closed = await close(session.token, entry.productRepo, target);
    log.info(`tablero: ${session.login} cerró ${entry.productRepo}#${target}`);
    return closed;
  }
  if (action.id === 'unblock' && !text) {
    await withActiveRepo(entry, () => unblockIssue(target, session.login));
    log.info(`tablero: ${session.login} destrabó ${entry.productRepo}#${target}, sin respuesta`);
    return {};
  }
  const posted = await post(session.token, entry.productRepo, target, actionComment(action, text || undefined, app || undefined));
  log.info(`tablero: ${session.login} pidió ${action.id} en ${entry.productRepo}#${target} (${posted.url})`);
  // The answer is all the person writes; putting the issue back in the
  // pipeline is ronin's, as when someone moves the label by hand.
  if (action.id === 'unblock') await withActiveRepo(entry, () => unblockIssue(target, session.login));
  return { url: posted.url };
}

// The answers to the questions ronin left on an issue that isn't blocked
// (#661: a spike's, in its body): kept in ronin, never on GitHub, as a
// request already answered, so the next run on the issue reads them with
// what else was asked from the tablero (agent-task.ts's tableroContext). A
// blocked issue's go with Destrabar instead, which takes it up again.
export async function recordIssueAnswers(entry: RepoEntry, issueNumber: number, login: string, rawText: unknown): Promise<{ command: Command }> {
  const db = getDb();
  if (!db) throw new ActionError('Sin base de datos, responde en el issue.');
  const text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TEXT) : '';
  if (!text) throw new ActionError('Elige o escribe al menos una respuesta.');
  const { command } = await createCommand(db, { repo: entry.productRepo, number: issueNumber, kind: 'issue-answers', args: { text }, requestedBy: login });
  await noteCommand(db, command.id, 'Guardé tus respuestas: las lee la próxima corrida de este issue.');
  log.info(`tablero: ${login} respondió las preguntas de ${entry.productRepo}#${issueNumber} (comando ${command.id})`);
  return { command: (await finishCommand(db, command.id))! };
}

// Delegated to ronin (#503; in every mode since B5c): ready in the model,
// and assigned to ronin's account where it has one to assign
// (ModelWrites.delegate). The issue gets `ronin` (what the import and
// the dashboard read as ronin's) and `ronin:issue-fix` (a work of its own
// fix, as an assigned issue), the import brings it into the model, and
// its work goes to ready: the next pass starts it (discoverDelegatedIssues),
// and its reflection puts ronin:ready.
export async function delegateIssue(entry: RepoEntry, issue: number, login: string): Promise<void> {
  const db = getDb();
  if (!db) throw new ActionError('Para delegar hace falta la base de datos.');

  await withActiveRepo(entry, async () => {
    await addIssueLabels(issue, [LABEL_MANAGED, LABEL_DIRECT_ISSUE]);
    // An issue the model doesn't have yet, the write imports first, only it
    // besides what the model has (#592): the repo's other issues can be a
    // team ronin's. One it has goes straight on (#504): the import read
    // the whole repo on GitHub on every delegation.
    await modelWrites('dashboard')
      .delegate(issue, login)
      .catch((error) => {
        log.error(`tablero: no se pudo delegar #${issue} en el modelo`, error);
        throw new ActionError(`No se pudo delegar #${issue}: el modelo no lo tiene. Vuelve a intentarlo.`);
      });
  });
  log.info(`tablero: ${login} le delegó ${entry.productRepo}#${issue} a ronin`);
}

// Asked straight to ronin: the command, and what answers it started with
// it, to answer there. A preview or resolving conflicts, in their worker;
// asked again while the first waits or runs, the first, with who asked for
// it. Auto-merge, here: it's a label and an answer.
async function askRonin(
  entry: RepoEntry,
  action: ActionView & { target: number },
  login: string,
  text: string,
  app: string,
  wake?: Wake,
  ref?: ItemRef,
): Promise<{ command: Command; existing: boolean }> {
  const db = getDb()!;
  const woken = (flows: string[], resources = [issueResource(action.target)]) =>
    (wake ?? (async () => {}))(entry.productRepo, resources, flows).catch((error) =>
      log.error(`tablero: no se pudo despertar #${action.target}; lo toma el próximo tick`, error),
    );
  // The internal review asked again (#491): its head is due again, and the
  // issue's flow, which runs it, is woken up.
  if (action.id === 'internal-review') {
    const { command } = await createCommand(db, { repo: entry.productRepo, number: action.target, kind: 'internal-review', requestedBy: login });
    await withActiveRepo(entry, () => clearInternalReviewFailure(action.target));
    await noteCommand(db, command.id, 'La review interna vuelve a correr en cuanto retome el issue. Si encuentra algo, lo arregla antes del merge.');
    const done = (await finishCommand(db, command.id))!;
    const issue = ref ? refIssue(ref) : undefined;
    await woken(['issues'], [...(issue !== undefined ? [issueResource(issue)] : []), prResource(action.target)]);
    log.info(`tablero: ${login} pidió la review interna de ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command: done, existing: false };
  }
  // Writes that didn't go out (#501, §7), sent again or discarded as the
  // person, with what waited behind them going next.
  if (action.id === 'retry-writes' || action.id === 'discard-writes') {
    const retry = action.id === 'retry-writes';
    const { command } = await createCommand(db, { repo: entry.productRepo, number: action.target, kind: action.id, requestedBy: login });
    const scope = ref ? stuckScope(ref, [action.target]) : { numbers: [action.target] };
    const handled = await unblockStuckWrites(db, entry.productRepo, scope, retry ? 'retry' : 'discard', login);
    await noteCommand(db, command.id, stuckNote(handled, retry));
    const done = (await finishCommand(db, command.id))!;
    await woken(['issues']);
    log.info(`tablero: ${login} ${retry ? 'reintentó' : 'descartó'} ${handled} escritura(s) de ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command: done, existing: false };
  }
  // The answer that unblocks an issue: kept for the agent that takes it up
  // again (agent-task.ts gives it what was asked from the tablero), and the
  // issue back in the pipeline, as when someone moves the label by hand.
  if (action.id === 'unblock') {
    const { command } = await createCommand(db, {
      repo: entry.productRepo,
      number: action.target,
      kind: 'unblock',
      args: text ? { text } : {},
      requestedBy: login,
    });
    await withActiveRepo(entry, () => unblockIssue(action.target, login));
    await noteCommand(db, command.id, text ? 'Destrabado: retomo el issue con tu respuesta.' : 'Destrabado: retomo el issue.');
    const done = (await finishCommand(db, command.id))!;
    await woken(['issues']);
    log.info(`tablero: ${login} destrabó ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command: done, existing: false };
  }
  // A /spike, /spec, /prototype or /explore, read by the issue commands' flow as if it were written on the issue.
  if (action.id === 'spike' || action.id === 'spec' || action.id === 'prototype' || action.id === 'explore') {
    const { command, existing } = await createCommand(db, {
      repo: entry.productRepo,
      number: action.target,
      kind: action.id,
      args: { ...(app ? { app } : {}), ...(text ? { text } : {}) },
      requestedBy: login,
      dedupeKey: `${action.id}:${entry.productRepo}#${action.target}`,
    });
    if (!existing) await woken(['issue-commands']);
    log.info(`tablero: ${login} pidió ${action.id} en ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command, existing };
  }
  if (action.id === 'auto-merge-on' || action.id === 'auto-merge-off')
    return { command: await autoMergeDirect(entry, action.target, login, action.id === 'auto-merge-on'), existing: false };
  if (action.id === 'resolve-conflicts') {
    const { command, existing } = await createCommand(db, {
      repo: entry.productRepo,
      number: action.target,
      kind: action.id,
      requestedBy: login,
      dedupeKey: `conflicts:${entry.productRepo}#${action.target}`,
    });
    if (!existing) launchConflictsWorker({ repo: entry.productRepo, prNumber: action.target, command: command.id });
    log.info(`tablero: ${login} pidió resolver los conflictos de ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command, existing };
  }
  const stop = action.id === 'preview-stop';
  const args = stop ? undefined : [app, text].filter(Boolean).join('\n\n') || undefined;
  const { command, existing } = await createCommand(db, {
    repo: entry.productRepo,
    number: action.target,
    kind: action.id,
    requestedBy: login,
    args: { ...(app ? { app } : {}), ...(text ? { text } : {}) },
    dedupeKey: `preview:${entry.productRepo}#${action.target}`,
  });
  if (existing) return { command, existing };
  launchPreviewWorker({
    repo: entry.productRepo,
    prNumber: action.target,
    ...(stop ? { action: 'stop' as const } : { action: 'up' as const, ...(args ? { args } : {}) }),
    command: command.id,
  });
  log.info(`tablero: ${login} pidió ${action.id} en ${entry.productRepo}#${action.target} (comando ${command.id})`);
  return { command, existing };
}

// Auto-merge on or off, asked from the tablero (#446): the label, and the
// answer in the command — also after approving from the decision bar.
// It answers with the command running (#504): turning it on reads every open
// PR and writes the label, 1 to 3 s, and an approval waited for it. The rest
// goes on here, and the page sees it end by the bus (the command's event).
const autoMerges = new Set<Promise<unknown>>();

export async function autoMergeDirect(entry: RepoEntry, prNumber: number, login: string, on: boolean): Promise<Command> {
  const db = getDb()!;
  const { command } = await createCommand(db, { repo: entry.productRepo, number: prNumber, kind: on ? 'auto-merge-on' : 'auto-merge-off', requestedBy: login });
  const started = (await startCommand(db, command.id)) ?? command;
  const going = (async () => {
    try {
      const { reply, refused } = await withActiveRepo(entry, () => setAutoMerge(prNumber, on ? 'on' : 'off'));
      await noteCommand(db, command.id, reply);
      log.info(`tablero: ${login} ${on ? 'activó' : 'desactivó'} el auto-merge de ${entry.productRepo}#${prNumber} (comando ${command.id})`);
      await finishCommand(db, command.id, refused ? { error: reply } : {});
    } catch (error) {
      log.error(`tablero: no se pudo cambiar el auto-merge de ${entry.productRepo}#${prNumber} (comando ${command.id})`, error);
      await finishCommand(db, command.id, { error: (error as Error).message }).catch(() => {});
    }
  })();
  autoMerges.add(going);
  void going.finally(() => autoMerges.delete(going));
  return started;
}

// For the tests: the auto-merges still going, ended.
export async function autoMergesSettled(): Promise<void> {
  await Promise.all([...autoMerges]);
}

// A comment on the item's issue or PR (its tab's), as the person, from the
// box under its conversation: the same comment they'd leave on GitHub, and
// ronin reads it as such, when it takes the issue or when it's mentioned.
export async function runComment(
  entry: RepoEntry,
  detail: ItemDetail | undefined,
  session: Session,
  on: 'issue' | 'pr',
  rawText: unknown,
  post: (token: string, repo: string, number: number, body: string) => Promise<Posted> = commentOnIssue,
): Promise<{ url: string; number: number; comment: { author: string; body: string; createdAt: string; url: string } }> {
  const doc = on === 'issue' ? detail?.issue : detail?.pr;
  if (!doc) throw new ActionError(on === 'issue' ? 'Este ítem no tiene un issue.' : 'Este ítem no tiene un pull request.');
  const text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TEXT) : '';
  if (!text) throw new ActionError('Falta el texto.');
  const posted = await post(session.token, entry.productRepo, doc.number, text);
  log.info(`tablero: ${session.login} comentó en ${entry.productRepo}#${doc.number} (${posted.url})`);
  // As the item's page shows it, for the dashboard's cache (items/routes.ts).
  return { url: posted.url, number: doc.number, comment: { author: session.login, body: text, createdAt: new Date().toISOString(), url: posted.url } };
}
