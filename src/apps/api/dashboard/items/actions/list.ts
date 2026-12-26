import { branchIdOf } from '@domains/model/stack.js';
import type { MergeReadiness } from '@domains/develop/merge.js';
import { appsTouched } from '@domains/runtime/manifest.js';
import { getDb } from '@platform/db/db.js';
import { install } from '@platform/config/reach.js';
import type { ActionDraft, ActionId, ActionView, IssueView, ItemDetail, ItemRef, ListedAction, RepoGithub } from '../types.js';
import { decideActions, type ActionPerson } from './decide.js';
import {
  appChoice,
  blockedSpec,
  cancelActions,
  closeWorkActions,
  closingNote,
  editIssueAction,
  linkActions,
  pauseActions,
  pausedUnblock,
  pendingActions,
  resumeActions,
  resumedInstead,
  stuckActions,
  unblockAction,
  type OpenSpec,
} from './parts.js';
import { actionComment, onReadOnlyIssue } from './view.js';
import { sliceOfIssue } from '../detail.js';

// The actions that go straight to ronin, with a database to keep them.
const DIRECT: ReadonlySet<ActionId> = new Set([
  'preview',
  'preview-data',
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

// What an item's list is made from. Only actionsOf (service/detail.ts) puts
// it together: what the page shows and what runs an action are one list (#1081).
export interface ListContext {
  ref: ItemRef;
  gh?: RepoGithub;
  detail?: ItemDetail;
  // The repo's apps, each with its folder, to tell which one a PR changes.
  apps?: Record<string, string>;
  // Who asks: the same item offers each person their own.
  person: ActionPerson;
  // Its PR is an exploration's (#93), with its own approval.
  exploration?: boolean;
  // Its work's own runs going now (#1192).
  running?: string[];
  // Whether its PR can be merged now (service/merge.ts); without it, merging isn't offered.
  merge?: MergeReadiness | null;
}

// Where the page draws each one that isn't in its Acciones menu.
const PLACE: Partial<Record<ActionId, ActionView['place']>> = {
  approve: 'head',
  'approve-spec': 'head',
  'request-changes': 'head',
  'close-pr': 'state',
  'to-draft': 'state',
  'to-ready': 'state',
  'edit-pr': 'chat',
  'edit-issue': 'chat',
  'resolve-thread': 'thread',
  'reply-comment': 'thread',
  comment: 'composer',
};

// Which ones the chat does only after the person confirms them on a card
// (#1081): what other people see or can't be undone. Every action is here,
// so a new one doesn't compile until it's decided.
const CONFIRM: Record<ActionId, boolean> = {
  approve: true,
  'approve-spec': true,
  'request-changes': true,
  merge: true,
  'close-pr': true,
  'ask-review': false,
  'to-draft': true,
  'to-ready': true,
  'edit-pr': true,
  'edit-issue': true,
  'resolve-thread': false,
  // Into the person's pending review at once; without one, a card (chat/actions/take.ts).
  'reply-comment': true,
  // It goes out as the person, in their words: a card with the text whole.
  comment: true,
  preview: false,
  'preview-data': false,
  'preview-stop': false,
  'resolve-conflicts': true,
  'auto-merge-on': true,
  'auto-merge-off': true,
  unblock: true,
  assign: true,
  spike: true,
  spec: true,
  prototype: true,
  explore: true,
  'close-issue': true,
  'finish-work': true,
  'discard-work': true,
  'pause-work': true,
  'cancel-run': true,
  'resume-work': true,
  'rerun-checks': true,
  'internal-review': true,
  'retry-writes': true,
  'discard-writes': true,
  'live-edit': true,
  // Only the page has it: the chat reads the item on its own.
  refresh: false,
  'link-pr': true,
  'replace-pr': true,
  'unlink-pr': true,
  // Never listed: only the chat asks for it (#1149). It writes nothing anyone else sees.
  analyze: false,
  mark: false,
  'undo-change': false,
  'preview-vars': true,
  'part-change': true,
  'plan-edit-part': true,
  'plan-add-part': true,
  'plan-remove-part': true,
  'plan-read': false,
  'request-propose': false,
  'request-decide': false,
  'request-message': false,
};

export function listActions(ctx: ListContext): ActionView[] {
  if (!ctx.person.can) return [];

  const listed = [
    ...withSpec(baseActions(ctx), ctx.ref, ctx.gh),
    ...decideActions(ctx.detail?.pr, ctx.person, ctx.exploration, ctx.merge),
    ...commentAction(ctx.detail),
    ...editIssueAction(ctx.detail),
  ];

  const actions = listed.map((a): ActionView => ({ ...a, place: PLACE[a.id] ?? 'menu', confirm: CONFIRM[a.id] }));

  return ctx.detail?.issue?.readOnly ? onReadOnlyIssue(actions) : actions;
}

// Last, on any item, whatever its state: for when what ronin shows isn't
// what the integration has (#1293).
export const REFRESH: ActionView = {
  id: 'refresh',
  label: 'Actualizar',
  command: 'volver a leer',
  help: 'Vuelve a leer ahora el issue y su pull request. Para cuando lo que ves no coincide con lo que hay en la integración.',
  preview: '',
  place: 'menu',
  confirm: CONFIRM.refresh,
};

// Comentar, the box under the conversation of the item's issue or PR
// (Doc.tsx): there's one for each of them the page shows.
function commentAction(detail: ItemDetail | undefined): ListedAction[] {
  if ((!detail?.issue || detail.issue.readOnly) && !detail?.pr) return [];

  return [{ id: 'comment', label: 'Comentar', command: 'comentar', help: 'El comentario sale a tu nombre.', preview: '' }];
}

// The issue as its spec is named (#772): a GitHub issue's number, or a work's key in lowercase.
export function specIssueOf(ref: ItemRef): string | null {
  if (ref.kind === 'issue') return String(ref.number);

  return ref.kind === 'work' ? branchIdOf(ref.key) : null;
}

// The item's spec going on, if it has one.
function openSpecOf(ref: ItemRef, gh: RepoGithub | undefined): OpenSpec | undefined {
  const issue = specIssueOf(ref);

  return issue !== null ? gh?.specs?.find((s) => s.issue === issue) : undefined;
}

// «Pedir un spec» opens its conversation in the issue (#772), and while
// one is going on the issue offers neither asking for another nor
// delegating it. Closing the issue stops it (spec/stop.ts).
function withSpec(actions: ListedAction[], ref: ItemRef, gh: RepoGithub | undefined): ListedAction[] {
  const open = openSpecOf(ref, gh);
  const delegated = actions.some((a) => a.id === 'unblock');
  if (!open)
    return actions.map((a) => {
      if (a.id !== 'spec') return a;
      const { direct: _, command: _c, ...rest } = a;

      return {
        ...rest,
        command: delegated ? 'convertir en spec' : 'pedir un spec',
        opens: 'spec' as const,
        help: delegated
          ? 'En vez de responder la pregunta, se analiza el issue y el código y se conversa aquí mientras se escribe el spec. El issue sigue bloqueado mientras tanto; al aprobar el spec, se implementa en partes en lugar del arreglo directo.'
          : 'Analiza el issue y el código, y conversa contigo aquí mientras escribe el spec, que ves como borrador en Archivos. Al aprobarlo se arman sus partes.',
        text: {
          required: false,
          label: 'Por dónde empezar (opcional)',
          placeholder: 'Por ejemplo: me preocupa que la aplicación móvil calcula el total por su cuenta',
        },
      };
    });

  // Nor unblocking it: its single fix would run alongside the spec.
  const kept = actions.filter((a) => a.id !== 'spec' && a.id !== 'assign' && a.id !== 'unblock');
  const pr: ListedAction[] = [];
  // One of the specs git (#1141) is approved here, once there's a draft
  // and ronin isn't answering: its branch goes to the workspace's specs
  // and its work starts.
  if (open.local && open.drafted && !open.working)
    pr.push({
      id: 'approve-spec',
      label: 'Aprobar el spec',
      command: 'aprobar el spec',
      opens: 'spec-approve',
      help: 'El spec queda aprobado como está y ya no cambia: se arman sus partes y empieza la primera. Un ajuste después se hace sobre las partes.',
      preview: '',
    });
  const closing = kept.findIndex((a) => CLOSES_ITEM.has(a.id));

  return closing < 0 ? [...kept, ...pr] : [...kept.slice(0, closing), ...pr, ...kept.slice(closing)];
}

const CLOSES_ITEM: ReadonlySet<ActionId> = new Set(['close-issue', 'finish-work', 'discard-work']);

// A delegated issue that ronin left waiting for an answer, before any pull
// request of its: instead of answering, it can become a spec. Its work stays
// blocked while the spec goes on, so its single fix never runs alongside it,
// and the spec's plan replaces that fix once it's approved.
export function specInsteadOfFix(work: Pick<IssueView, 'status' | 'prs' | 'slices'>, pr: number | undefined): boolean {
  return work.status === 'blocked' && pr === undefined && !work.prs?.length && work.slices.every((s) => s.prNumber === null || s.prNumber === undefined);
}

function baseActions({ ref, gh, detail, apps: paths = {}, running = [] }: ListContext): ListedAction[] {
  const apps = Object.keys(paths);
  const actions: Array<ActionDraft> = [];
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
        help: 'No corrió en el último commit: falló. Vuelve a correr en cuanto se retoma el issue, y arregla lo que encuentre antes del merge.',
      });
    }
    const preview = gh?.previews.find((p) => p.prNumber === prNumber);
    // With several apps, which one: the one up now, or the only one the PR changes.
    const touched = apps.length > 1 && prDoc?.files ? appsTouched(Object.fromEntries(apps.map((a) => [a, { path: paths[a] ?? '' }])), prDoc.files) : [];
    const up = preview && apps.includes(preview.appName) ? preview.appName : undefined;
    const pick = up
      ? { app: up, appNote: preview?.paused ? 'pausada' : 'arriba ahora' }
      : touched.length === 1
        ? { app: touched[0], appNote: 'la que cambia el pull request' }
        : {};
    if (preview && !preview.paused)
      actions.push({
        id: 'preview-data',
        label: `Ajustar los datos de la preview${on}`,
        command: 'ajustar los datos',
        target: prNumber,
        help: 'Sobre los que ya tiene, sin volver a levantarla: agregar, corregir o quitar.',
        text: { required: true, label: 'Qué cambiar', placeholder: 'Por ejemplo: deja vencido el último pedido' },
      });
    actions.push({
      id: 'preview',
      label: `${preview?.paused ? 'Reanudar la preview' : preview ? 'Levantar de cero la preview' : 'Levantar una preview'}${on}`,
      command: '/preview',
      target: prNumber,
      ...(apps.length > 1 ? { apps, ...pick } : {}),
      ...(preview && !preview.paused ? { rebuilds: { current: !preview.held } } : {}),
      help: preview?.paused
        ? 'Vuelve con sus datos, en el último commit. Con otro texto, se levanta de cero.'
        : preview
          ? 'Con una base y datos nuevos: lo que se preparó o se cambió en ella se pierde.'
          : 'Con los datos que piden los pasos de prueba del pull request.',
      text: {
        required: false,
        label: 'Qué preparar, además de los pasos de prueba (opcional)',
        placeholder: 'Por ejemplo: un cliente con más de 10 pedidos creados',
      },
    });
    if (preview)
      actions.push({
        id: 'preview-stop',
        label: `Bajar la preview${on}`,
        command: '/preview stop',
        target: prNumber,
        help: preview.paused ? `${preview.appName}, pausada: se borran también sus datos.` : `${preview.appName}, arriba ahora.`,
      });
    actions.push(
      prDoc?.autoMerge
        ? {
            id: 'auto-merge-off',
            label: `Desactivar el auto-merge${on}`,
            command: '/auto-merge off',
            target: prNumber,
            help: 'El pull request espera a que alguien lo mergee.',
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
    // The repo's open PRs that are no issue's yet, to link one (#945).
    const taken = new Set([
      ...(gh?.issues.flatMap((i) => [...(i.prs ?? []), ...i.slices.flatMap((sl) => sl.prNumber ?? [])]) ?? []),
      ...Object.keys(gh?.prIssue ?? {}).map(Number),
    ]);
    const link = (w: { linked?: Array<{ number: number; state: string }> } | undefined) => linkActions(w, ref.pr, detail, gh?.prs ?? [], taken);
    // Closed and not ronin's: there's only importing it, in its head (#1292).
    if (ref.pending?.closed) return finished([]);
    if (ref.pending) return finished([...pendingActions(ref.pending.repos, detail?.work?.tracker ?? 'el tracker', apps, ref.pending.repo), ...link(undefined)]);
    const work = gh?.issues.find((i) => i.id === ref.id);
    const tracker = detail?.work?.tracker ?? 'el tracker';
    // Ended, and open again in its tracker (#1423).
    if (!work) return finished([...(detail?.work?.status === 'open' ? resumeActions(detail.ended, tracker) : []), ...actions]);
    // Nobody delegated it yet: as one the model doesn't have (#699), in its repo.
    if (work.undelegated && ref.pr === undefined) actions.push(...pendingActions([], tracker, apps));
    actions.push(...link(work));
    actions.unshift(...stuckActions(detail, ref.pr, ''));
    if (specInsteadOfFix(work, ref.pr)) actions.unshift(blockedSpec(undefined, apps));
    if (work.status === 'blocked')
      actions.unshift(
        pausedUnblock({ ...unblockAction(undefined), help: 'Se retoma enseguida. Si hacía falta una respuesta, déjala antes en el issue.' }, work.paused),
      );
    const pause = pauseActions(work, undefined);
    if (work.paused) actions.unshift(...pause);
    else actions.push(...pause);
    actions.push(...cancelActions(running, undefined));
    actions.push(...closeWorkActions(work, undefined, tracker, ref.pr, openSpecOf(ref, gh)));
    return finished(actions);
  }
  const issue = ref.kind === 'issue' ? gh?.issues.find((i) => i.number === ref.number) : undefined;
  const open = ref.kind === 'issue' ? gh?.openIssues.find((i) => i.number === ref.number) : undefined;
  // A slice's sub-issue (#1002) is its work's: nothing to delegate.
  const slice = ref.kind === 'issue' && gh ? sliceOfIssue(gh, `${gh.repo}#${ref.number}`) : null;
  // Imported and not delegated yet (#1292): what one ronin doesn't have is offered.
  const waiting = issue ? issue.undelegated && prNumber === undefined : open;
  if (waiting && !slice) {
    const before: Array<ActionDraft> = [
      {
        id: 'assign',
        // Delegated in the model (B5c), in every mode: the tracker shows it.
        label: 'Delegar',
        command: 'delegar',
        target: ref.number,
        primary: true,
        help: 'Lo toma enseguida: lee el issue con sus comentarios y, si no queda claro qué hacer, pregunta en el issue antes de tocar código. Si queda claro, abre un pull request.',
        text: {
          required: false,
          label: 'Contexto (opcional): queda como comentario tuyo antes de delegarlo',
          placeholder: 'Por ejemplo: el caso que falla es con un cliente sin pedidos',
        },
      },
    ];
    before.push({
      id: 'spike',
      label: 'Investigar (spike)',
      command: '/spike',
      target: ref.number,
      ...appChoice(apps),
      help: 'Investiga en solo lectura y agrega una sección de contexto al issue. No lo toma ni abre un pull request.',
      text: { required: false, label: 'Qué investigar (opcional)', placeholder: 'Por ejemplo: de dónde sale el total del checkout' },
    });
    before.push({
      id: 'spec',
      label: 'Pedir un spec',
      command: '/spec',
      target: ref.number,
      ...appChoice(apps),
      help: 'Lo convierte en un spec: investiga, pregunta en el issue lo que falte y abre un pull request draft con el spec. Lo implementa cuando marcas el pull request ready for review.',
      text: { required: false, label: 'Qué tener en cuenta (opcional)', placeholder: 'Por ejemplo: que se pueda hacer en varias entregas' },
    });
    if (apps.length) {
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
    actions.unshift(...(detail?.ended ? resumedInstead(before, detail.ended, ref.number) : before));
  }
  // Writes about it that didn't go out (#501, §7): nothing after them goes
  // until a person decides.
  actions.unshift(...stuckActions(detail, ref.number, ' a GitHub'));
  if (issue && ref.kind === 'issue' && specInsteadOfFix(issue, prNumber)) actions.unshift(blockedSpec(ref.number, apps));
  if (issue?.status === 'blocked') actions.unshift(pausedUnblock(unblockAction(ref.number), issue.paused));
  const pause = issue ? pauseActions(issue, ref.number) : [];
  if (issue?.paused) actions.unshift(...pause);
  else actions.push(...pause);
  if (issue) actions.push(...cancelActions(running, ref.number));
  // Last: the ones that end it. ronin's, in the model; any other, on GitHub.
  if (issue) actions.push(...closeWorkActions(issue, ref.number, 'GitHub', prNumber, openSpecOf(ref, gh)));
  else if (open) {
    actions.push({
      id: 'close-issue',
      label: 'Cerrar el issue',
      command: 'close',
      target: ref.number,
      help: `Lo cierra como no planeado.${closingNote(prNumber, openSpecOf(ref, gh)) || ' Se deja de trabajar.'}`,
      text: {
        required: false,
        label: 'Por qué (opcional): queda como comentario tuyo antes de cerrarlo',
        placeholder: 'Por ejemplo: ya no hace falta, lo cubre otro issue',
      },
    });
  }
  return finished(actions);
}

function finished(actions: ActionDraft[]): ListedAction[] {
  return actions
    .filter((a) => offered(a.id))
    .map((a) => ({
      ...a,
      preview: actionComment(a, a.text ? '…' : undefined, a.apps ? '{app}' : undefined),
      // What's done to a work of another tracker goes to the model right away.
      ...(isDirect(a.id) && a.target !== undefined ? { direct: true } : {}),
    }));
}
