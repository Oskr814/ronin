import type { ClosedWorkView } from '@domains/model/resume.js';
import type { ActionDraft, ItemDetail, ListedAction, RepoGithub } from '../types.js';

// The actions that several kinds of item share: the writes that didn't go
// out, Destrabar, closing a work, and an issue nobody delegated yet.

// Destrabar: with the person's answer where the dashboard comments (an
// issue of the repo, by its number); on a work of another tracker, without.
// Writes about it that didn't go out (#501, §7): nothing after them goes
// until a person decides. `where`: « a GitHub» for a GitHub issue or PR;
// a work of another tracker may have them on its tracker, or on its PR.
export function stuckActions(detail: ItemDetail | undefined, target: number | undefined, where: string): Array<ActionDraft> {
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
      help: 'Se vuelven a mandar ya, y después las que esperaban detrás. Para cuando lo que falló ya se arregló: un permiso, un token, un label borrado.',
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

export const stuckNote = (handled: number, retry: boolean) => {
  const them = handled === 1 ? 'La escritura' : `Las ${handled} escrituras`;
  return retry ? `${them} vuelve${handled === 1 ? '' : 'n'} a salir ya.` : `${them} no se manda${handled === 1 ? '' : 'n'}.`;
};

export function unblockAction(target: number | undefined): ActionDraft {
  return {
    id: 'unblock',
    label: 'Destrabar',
    command: 'destrabar',
    ...(target !== undefined ? { target } : {}),
    primary: true,
    help: 'Se retoma enseguida, con tu respuesta si hacía falta una.',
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

// Pausing one of ronin's works, or resuming it (#973): once ronin is on
// it, as the tick decides on it then. Resumed, a blocked one waits for
// Destrabar still.
export function pauseActions(work: { status: string; paused?: unknown }, target: number | undefined): Array<ActionDraft> {
  const at = target !== undefined ? { target } : {};
  if (work.paused) {
    const help = work.status === 'blocked' ? 'Vuelve al tick, pero sigue bloqueado hasta Destrabar.' : 'Se retoma en el siguiente tick, donde quedó.';

    return [{ id: 'resume-work', label: 'Reanudar', command: 'reanudar', ...at, primary: true, help }];
  }
  if (work.status === 'other') return [];

  return [
    {
      id: 'pause-work',
      label: 'Pausar',
      command: 'pausar',
      ...at,
      help: 'No se lanza nada más de este trabajo hasta Reanudar. Lo que ya corre termina, y lo abierto se puede revisar y mergear.',
      text: {
        required: false,
        label: 'Motivo (opcional: lo ve quien abra el trabajo)',
        placeholder: 'Por ejemplo: la parte 3 depende de un cambio que se hace a mano',
      },
    },
  ];
}

// Cancelling what runs now for the work (#1192): the agent is cut, and the
// work stays paused until someone resumes it.
export function cancelActions(running: string[], target: number | undefined): Array<ActionDraft> {
  if (!running.length) return [];

  return [
    {
      id: 'cancel-run',
      label: 'Cancelar la corrida',
      command: 'cancelar la corrida',
      ...(target !== undefined ? { target } : {}),
      runs: running,
      help: 'Corta ahora al agente y pausa el trabajo hasta Reanudar. Lo que ya subió queda en su rama; lo que no subió se pierde, y la corrida dice qué era.',
      text: {
        required: false,
        label: 'Motivo (opcional: lo ve quien abra el trabajo)',
        placeholder: 'Por ejemplo: va por un camino que no es, lo aclaro antes en el issue',
      },
    },
  ];
}

// A paused work's Destrabar: it closes the block, and the pause stays.
export function pausedUnblock<T extends ActionDraft>(action: T, paused: unknown): T {
  return paused ? { ...action, primary: false, help: 'Cierra el bloqueo. Sigue pausado hasta Reanudar.' } : action;
}

export type OpenSpec = NonNullable<RepoGithub['specs']>[number];

// What closing the issue does to what it has open: its spec stops, with its
// pull request (spec/stop.ts); any other pull request stays.
export function closingNote(pr: number | undefined, spec: OpenSpec | undefined): string {
  const specPr = spec?.prNumber ?? undefined;
  const closes = specPr !== undefined ? `cierra su pull request #${specPr} sin mergearlo` : 'borra el borrador';
  const stops = spec ? ` También detiene el spec en curso: ${closes}, y la conversación queda en el issue.` : '';
  const stays = pr !== undefined && pr !== specPr ? ` El pull request #${pr} queda abierto: para cerrarlo también, usa Cerrar en el pull request.` : '';

  return stops + stays;
}

// Closing one of ronin's works (B5c): done, once it started, or discarded.
// `target`, the issue's number where the dashboard comments the reason.
export function closeWorkActions(
  work: { status: string },
  target: number | undefined,
  tracker: string,
  pr: number | undefined,
  spec: OpenSpec | undefined,
): Array<ActionDraft> {
  const open = closingNote(pr, spec);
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
            help: `Se deja de trabajar y ${tracker} lo muestra cerrado como completado.${open}`,
            ...why,
          },
        ]
      : []),
    {
      id: 'discard-work',
      label: 'Descartar',
      command: 'descartar',
      ...(target !== undefined ? { target } : {}),
      help: `Se deja de trabajar y ${tracker} lo muestra cerrado como no planeado.${open}`,
      ...why,
    },
  ];
}

// The app a spec or a spike is about, to choose one. None while the repo
// has no manifest: they only read the repo, and go without.
export const appChoice = (apps: string[]): { apps?: string[] } => (apps.length ? { apps } : {});

export function blockedSpec(target: number | undefined, apps: string[]): ActionDraft {
  return {
    id: 'spec',
    label: 'Convertir en spec',
    command: '/spec',
    ...(target !== undefined ? { target } : {}),
    ...appChoice(apps),
    help: '',
  };
}

// An issue whose work ended and is open again (#1423): Delegar, as taking
// it up again. Nothing when there's nothing left of its plan to do.
// `target`, the issue's number where the dashboard comments the context.
export function resumeActions(ended: ClosedWorkView | undefined, tracker: string, target?: number): Array<ActionDraft> {
  if (!ended || ended.stop) return [];

  const how = ended.onChange ? 'sigue con el pull request que quedó abierto' : 'lo toma enseguida, en una rama nueva';

  return [
    {
      id: 'assign',
      label: 'Retomar',
      command: 'retomar',
      ...(target !== undefined ? { target } : {}),
      primary: true,
      resumes: { onChange: ended.onChange !== undefined },
      help: `Se ${ended.as === 'done' ? 'dio por hecho' : 'descartó'} y el issue está abierto otra vez: ${how}. Lo anterior queda en su historial.`,
      text: {
        required: false,
        label:
          target !== undefined
            ? 'Contexto (opcional): queda como comentario tuyo'
            : `Contexto (opcional): queda también como comentario en ${tracker}, con la cuenta de la conexión`,
        placeholder: 'Por ejemplo: qué faltó la vez anterior',
      },
    },
  ];
}

// What's offered of a GitHub issue nobody took, on one like that: a spec would start it over.
export function resumedInstead(before: ActionDraft[], ended: ClosedWorkView, target: number): ActionDraft[] {
  return [...resumeActions(ended, 'GitHub', target), ...before.filter((a) => a.id !== 'assign' && a.id !== 'spec')];
}

// An issue of another tracker that ronin doesn't have yet (#699), as a
// GitHub issue nobody took: delegated, or a spec or an exploration asked,
// in the model and without a comment. `repos`: its workspace's, where it'd
// be delegated; `repo`, the one it's known to be of; `apps`, its page's.
export function pendingActions(repos: string[], tracker: string, apps: string[], repo?: string): Array<ActionDraft> {
  const actions: Array<ActionDraft> = [
    {
      id: 'assign',
      label: 'Delegar',
      command: 'delegar',
      primary: true,
      ...(repos.length > 1 ? { repos, ...(repo ? { repo } : {}) } : {}),
      help: `Lo toma enseguida: lee el issue con sus últimos comentarios de ${tracker} y, si no queda claro qué hacer, pregunta ahí antes de tocar código. Si queda claro, abre un pull request.`,
      text: {
        required: false,
        label: `Contexto (opcional): queda también como comentario en ${tracker}, con la cuenta de la conexión`,
        placeholder: 'Por ejemplo: el caso que falla es con un cliente sin pedidos',
      },
    },
  ];
  actions.push({
    id: 'spec',
    label: 'Pedir un spec',
    command: '/spec',
    ...appChoice(apps),
    help: `Lo convierte en un spec: investiga, pregunta en ${tracker} lo que falte y abre un pull request con el spec. Lo implementa cuando apruebas el pull request.`,
    text: { required: false, label: 'Qué tener en cuenta (opcional)', placeholder: 'Por ejemplo: que se pueda hacer en varias entregas' },
  });
  if (apps.length) {
    actions.push({
      id: 'explore',
      label: 'Explorar',
      command: '/explore',
      apps,
      help: 'Usa la aplicación como cada rol con lo que pide el issue como foco, y deja fichas con el antes y el después en el pull request de exploración. No lo toma ni cambia el código.',
      text: { required: false, label: 'En qué fijarse, además de lo que dice el issue (opcional)', placeholder: 'Por ejemplo: sobre todo en el teléfono' },
    });
  }
  return actions;
}

// Linking a pull request that already exists to an issue of JIRA (#945):
// offered while ronin isn't working it in its own, among the repo's open
// ones that aren't any issue's, also next to the ones it has (#956).
// Replacing one of its open ones by another, and unlinking one, once it has
// one a person linked. Only JIRA moves its issue on when the last one open
// merges (issues.advance).
export function linkActions(
  work: { linked?: Array<{ number: number; state: string }> } | undefined,
  pr: number | undefined,
  detail: ItemDetail | undefined,
  open: Array<{ number: number; title: string; headRefName: string; author: string; isDraft: boolean }>,
  taken: ReadonlySet<number>,
): Array<ActionDraft> {
  if (detail?.work?.tracker !== 'Jira' || detail.work.status !== 'open') return [];

  const tracker = detail.work.tracker;
  const linked = (work?.linked ?? []).filter((p) => p.state !== 'closed');
  // ronin's own: it works the issue there, and its merge is what moves it.
  if (pr !== undefined && !linked.some((p) => p.number === pr)) return [];

  const option = (p: (typeof open)[number]) => ({ number: p.number, title: p.title, branch: p.headRefName, author: p.author, draft: p.isDraft });
  const prs = open.filter((p) => !taken.has(p.number)).map(option);
  const mine = (p: { number: number }) => open.find((o) => o.number === p.number);
  const listed = linked.map((p) => {
    const read = mine(p);
    return read ? option(read) : { number: p.number, title: '', branch: '', author: '', draft: false };
  });
  const opened = linked.filter((p) => p.state === 'open' && mine(p)).map((p) => option(mine(p)!));
  const refs = linked.map((p) => `#${p.number}`).join(', ');
  const actions: Array<ActionDraft> = [
    linked.length
      ? {
          id: 'link-pr',
          label: 'Vincular otro pull request',
          command: 'vincular',
          prs,
          help: `Queda junto a ${refs}. El issue pasa a la siguiente transición de ${tracker} cuando se mergea el último que quede abierto.`,
        }
      : {
          id: 'link-pr',
          label: 'Vincular un pull request',
          command: 'vincular',
          prs,
          help: `Uno que ya existe: se muestra en este issue y queda su enlace en ${tracker}. Cuando se mergea, el issue pasa a la siguiente transición de su workflow. No se trabaja en él: para eso, Delegar.`,
        },
  ];
  if (opened.length)
    actions.push({
      id: 'replace-pr',
      label: 'Reemplazar el pull request',
      command: 'reemplazar',
      prs,
      linked: opened,
      help: `Se cierra en GitHub con un comentario que apunta al nuevo, y el nuevo queda en este issue y en ${tracker}. El issue no cambia de estado en ${tracker}.`,
    });
  if (linked.length)
    actions.push({
      id: 'unlink-pr',
      label: linked.length === 1 ? 'Desvincular el pull request' : 'Desvincular un pull request',
      command: 'desvincular',
      linked: listed,
      help: `Sale de este issue y su enlace sale de ${tracker}. En GitHub queda como está.`,
    });

  return actions;
}

// The issue's title and description (#1198): only the chat asks for it, and
// not on one that's only read from here.
export function editIssueAction(detail: ItemDetail | undefined): ListedAction[] {
  const issue = detail?.issue;
  if (!issue || issue.readOnly) return [];

  return [
    {
      id: 'edit-issue',
      label: 'Cambiar el título o la descripción',
      command: 'editar',
      target: issue.number,
      help: 'El cambio queda a tu nombre.',
      preview: '',
    },
  ];
}
