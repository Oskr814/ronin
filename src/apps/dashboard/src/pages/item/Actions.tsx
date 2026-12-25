import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, client, ok, type ItemCommand } from '@apps/dashboard/src/api.js';
import { askOfSpecHead, specKey, startSpec, type SpecConversation } from '@apps/dashboard/src/lib/spec.js';
import { type ItemView, reread, showDoc, useMarkdown, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from './model.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { addPending, dropPending, sentPending } from '@apps/dashboard/src/shell/pending.js';
import { commandsKey, loadRuns, queryClient, TRACKER_KEY } from '@apps/dashboard/src/shell/state.js';
import { commandName } from './Commands.js';
import {
  ACTION_TIMEOUT_MS,
  CLOSES,
  confirmLabel,
  FROM_TRACKER,
  hintVerb,
  LINKS,
  linkReady,
  modelDoneText,
  previewText,
  saidText,
  SILENT,
  PAUSES,
  typedText,
  baseText,
  type Asked,
} from './components/Actions/model.js';
import { PrPick } from './components/Actions/PrPick.js';
import { LinkedPick } from './components/Actions/LinkedPick.js';
import { RepoPick } from './components/Actions/RepoPick.js';
import { DelegatePick, type PickedBase, type PickedRun } from './components/Actions/DelegatePick.js';
import { DelegateCheck, useDelegateCheck } from './components/Actions/DelegateCheck.js';
import { PreviewVarsField, useVarsDraft } from './components/Actions/PreviewVarsField.js';
export { ActionsMenu, menuKey } from './components/Actions/ActionsMenu.js';
export type { Asked } from './components/Actions/model.js';

// The item's actions (#85): each one a command that exists on GitHub,
// commented as whoever is logged in (#93), the same comment they'd write
// there. The menu opens with M; in it a digit picks one, j/k or the arrows
// move, Enter asks for it.

// `busy`: what the page's Escape waits on; this dialog closes as it sends, so it never holds it.
// `reopen`: back with what was written and the error, if the page is still
// on the item.
export function ActionDialog({
  v,
  asked,
  close,
  reopen,
  busy,
}: {
  v: ItemView;
  asked: Asked;
  close: () => void;
  reopen: (asked: Asked) => void;
  busy: MutableRefObject<boolean>;
}) {
  const shell = useShell();
  const session = useSession();
  const markdown = useMarkdown();
  const change = useWords()(v.item.repo).change;
  const pr = change.one;
  const { action } = asked;
  const [text, setText] = useState(asked.retry?.text ?? '');
  const [app, setApp] = useState(asked.retry?.app ?? action.app ?? action.apps?.[0] ?? '');
  // Where, among its workspace's repos: an issue of another tracker (#699).
  // Its project's to start with; none known, it's picked: never the first one.
  const [repo, setRepo] = useState(asked.retry?.repo ?? action.repo ?? '');
  const [error, setError] = useState<string | null>(asked.retry?.error ?? null);
  const vars = useVarsDraft(asked.item);
  const first = useRef<HTMLTextAreaElement & HTMLButtonElement>(null);
  // The pull request to link (#945), and where it's searched; the one of the issue's it replaces or unlinks (#956).
  const [linked, setLinked] = useState<number | null>(null);
  const [old, setOld] = useState<number | null>(action.linked?.length === 1 ? action.linked[0].number : null);
  const pick = useRef<HTMLInputElement>(null);
  // The branch Delegar a ronin starts from (#1040).
  const [base, setBase] = useState<PickedBase | null>(null);
  const [run, setRun] = useState<PickedRun | null>(null);
  const assigning = action.id === 'assign';
  const { check, ready, seen } = useDelegateCheck(assigning, asked.item, v.detail?.data);
  // Sent once: the dialog closes as it goes, so the page's Escape is never held up by it.
  const sent = useRef(false);
  busy.current = false;
  useEffect(() => (pick.current ?? first.current)?.focus(), []);

  const typed = typedText(action, text);
  const preview = previewText(action, typed, app);
  const me = session.me;
  const tracker = v.detail?.data?.work?.tracker ?? 'GitHub';
  const said = saidText(action, { me, tracker, pr, repo, typed }) + (assigning && base ? baseText(base, pr) : '');
  const disabled =
    Boolean(action.text?.required && !text.trim()) ||
    (LINKS.has(action.id) && !linkReady(action, linked, old)) ||
    (Boolean(action.repos) && !repo) ||
    (assigning && !base?.valid) ||
    !ready;

  // Optimistic (#368): the dialog closes at once, and what it writes is in
  // the conversation of what it's on, as being sent — the comment as
  // previewed, or what's done when there's none. If it doesn't go, it
  // leaves the conversation and the dialog comes back with the text and why.
  const send = async () => {
    if (sent.current || disabled) return;
    sent.current = true;
    const body = {
      action: action.id,
      ...(text.trim() ? { text: text.trim() } : {}),
      ...(action.apps ? { app } : {}),
      ...(action.rebuilds ? { fresh: true } : {}),
      ...(action.repos ? { repo } : {}),
      ...(LINKS.has(action.id) && linked !== null ? { pr: linked } : {}),
      ...(LINKS.has(action.id) && old !== null ? { old } : {}),
      ...(assigning && base && base.name !== base.root ? { base: base.name } : {}),
      ...(assigning && run ? { run } : {}),
      ...(seen ? { seen } : {}),
    };
    if (action.opens) return toSpec(action.opens);
    // Awaited only with some written: the dialog closes as it's sent.
    const unsaved = vars.written ? await vars.save() : null;
    if (unsaved) {
      sent.current = false;
      return setError(unsaved);
    }
    if (action.direct) return askRonin(body);
    if (action.target === undefined || PAUSES.has(action.id)) return toModel(body);
    const shown = clickTimer('accion');
    const comments = !SILENT.has(action.id) || Boolean(typed);
    const pending = addPending({
      repo: v.item.repo,
      number: action.target,
      author: me,
      body: comments ? preview : '',
      ...(comments
        ? {}
        : {
            note:
              action.id === 'assign'
                ? 'Lo delegas.'
                : action.id === 'rerun-checks'
                  ? 'Relanzas los checks que fallaron.'
                  : action.id === 'finish-work'
                    ? 'Lo marcas como hecho.'
                    : action.id === 'discard-work'
                      ? 'Lo descartas.'
                      : 'Lo cierras como no planeado.',
          }),
    });
    close();
    // Its comment is where the answer will come: the tab of what it was on (the issue or its PR).
    const d = v.detail?.data;
    if (d) showDoc(asked.item, d.pr?.number === action.target ? 'pr' : 'issue');
    try {
      // A refusal makes the client's type of the answer {} (Explorar ahora's too): it's written here.
      const { url } = (await ok(
        client.api.items[':id'].actions.$post({ param: itemParam(asked.item), json: body }, { init: { signal: AbortSignal.timeout(ACTION_TIMEOUT_MS) } }),
      )) as { url?: string };
      shell.toast(
        action.id === 'assign'
          ? 'Listo: lo delegaste. Empieza enseguida.'
          : action.id === 'close-issue' || action.id === 'discard-work' || action.id === 'finish-work'
            ? `Listo: cerraste #${action.target}.`
            : action.id === 'rerun-checks'
              ? `Listo: GitHub vuelve a correr los checks que fallaron en #${action.target}.`
              : `Listo: comentaste en #${action.target}.`,
        url,
      );
      if (comments) {
        sentPending(pending, url);
        shown(reread(asked.item));
      } else {
        // Nothing in the conversation to wait for: the note goes once the item is read again.
        const read = reread(asked.item);
        shown(read);
        void read.then(() => dropPending(pending));
      }
    } catch (e) {
      dropPending(pending);
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      // No answer, or the connection dropped: the comment may well be out
      // already. The item is read again so its conversation says.
      const err = e as Error;
      const lost = err.name === 'TimeoutError' || err.name === 'AbortError' || err instanceof TypeError;
      const error = lost
        ? 'No llegó la respuesta del servidor. El comentario puede haberse publicado igual: mira la conversación del ítem antes de volver a intentar.'
        : `No se pudo: ${err.message}`;
      if (lost) void reread(asked.item);
      shell.toast(
        `No se pudo ${action.id === 'assign' ? 'delegar' : CLOSES.has(action.id) ? 'cerrar' : action.id === 'rerun-checks' ? 'relanzar los checks' : 'comentar'} #${action.target}: ${lost ? 'no llegó la respuesta del servidor' : err.message}`,
      );
      reopen({ ...asked, retry: { text, app, repo, error } });
    }
  };
  // A spec's conversation (#772): asked for, it shows in the issue's chat at
  // once, with ronin reading, and its draft in the Spec tab (#1086).
  const toSpec = async (opens: 'spec' | 'spec-approve') => {
    close();
    if (opens === 'spec') showDoc(asked.item, 'spec');
    try {
      if (opens === 'spec') {
        await startSpec(asked.item, { ...(action.apps ? { app } : {}), ...(text.trim() ? { text: text.trim() } : {}) });
        shell.toast('Listo: la respuesta llega en el chat, después de leer el issue y el código.');
        // An issue of the tracker the model didn't have: it leaves that list.
        void queryClient.invalidateQueries({ queryKey: TRACKER_KEY });
      } else {
        const id = queryClient.getQueryData<SpecConversation>(specKey(asked.item))?.session?.id;
        if (!id) throw new Error('el spec ya no está en curso');
        shell.toast(await askOfSpecHead(id));
      }
      void queryClient.invalidateQueries({ queryKey: specKey(asked.item) });
      void reread(asked.item);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      const err = e as Error;
      shell.toast(`No se pudo: ${err.message}`);
      reopen({ ...asked, retry: { text, app, repo, error: `No se pudo: ${err.message}` } });
    }
  };
  // On a work of another tracker (B5c): straight to the model, with nothing
  // to show in its conversation; the item, read again, says how it is.
  const toModel = async (body: { action: string }) => {
    const shown = clickTimer('accion');
    close();
    try {
      const done = (await ok(
        client.api.items[':id'].actions.$post({ param: itemParam(asked.item), json: body }, { init: { signal: AbortSignal.timeout(ACTION_TIMEOUT_MS) } }),
      )) as { existing?: boolean };
      shell.toast(modelDoneText(action, { pr: linked, old, tracker, change: pr, app, existing: done.existing, ref: change.ref }));
      // It leaves the tracker's list: it's ronin's now, with the same page.
      if (FROM_TRACKER.has(action.id) || action.id === 'link-pr') void queryClient.invalidateQueries({ queryKey: TRACKER_KEY });
      shown(reread(asked.item));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      const err = e as Error;
      const lost = err.name === 'TimeoutError' || err.name === 'AbortError' || err instanceof TypeError;
      if (lost) void reread(asked.item);
      shell.toast(`No se pudo: ${lost ? 'no llegó la respuesta del servidor' : err.message}`);
      reopen({
        ...asked,
        retry: { text, app, repo, error: lost ? 'No llegó la respuesta del servidor: mira el ítem antes de volver a intentar.' : `No se pudo: ${err.message}` },
      });
    }
  };
  // Straight to ronin (#446): under the item's activity at once, as asked
  // by the person; the command the server kept takes its place.
  const askRonin = async (body: { action: string; text?: string; app?: string }) => {
    const shown = clickTimer('pedir');
    const key = commandsKey(asked.item);
    const pending: ItemCommand = {
      id: `pending-${Date.now()}`,
      repo: v.item.repo,
      number: action.target ?? 0,
      workId: null,
      kind: action.id,
      args: { ...(body.app ? { app: body.app } : {}), ...(body.text ? { text: body.text } : {}) },
      requestedBy: me,
      status: 'queued',
      messages: [],
      runId: null,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
    };
    const without = (list: ItemCommand[] | undefined) => (list ?? []).filter((c) => c.id !== pending.id);
    queryClient.setQueryData<ItemCommand[]>(key, (list) => [pending, ...(list ?? [])]);
    close();
    try {
      const done = (await ok(
        client.api.items[':id'].actions.$post({ param: itemParam(asked.item), json: body }, { init: { signal: AbortSignal.timeout(ACTION_TIMEOUT_MS) } }),
      )) as { command?: ItemCommand; existing?: boolean };
      const command = done.command;
      queryClient.setQueryData<ItemCommand[]>(key, (list) => (command ? [command, ...without(list).filter((c) => c.id !== command.id)] : without(list)));
      shell.toast(
        command && done.existing
          ? `${command.requestedBy === me ? 'Ya lo habías pedido' : `Ya lo pidió ${command.requestedBy}`}: está en curso.`
          : `Listo: pediste ${command ? commandName(command, asked.item).replace(/^./, (x) => x.toLowerCase()) : 'eso'}. La respuesta queda en Corridas.`,
      );
      shown(loadRuns(asked.item));
    } catch (e) {
      queryClient.setQueryData<ItemCommand[]>(key, without);
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      const err = e as Error;
      const lost = err.name === 'TimeoutError' || err.name === 'AbortError' || err instanceof TypeError;
      if (lost) void loadRuns(asked.item);
      const error = lost
        ? 'No llegó la respuesta del servidor. Puede haberse pedido igual: mira los pedidos del ítem antes de volver a intentar.'
        : `No se pudo: ${err.message}`;
      shell.toast(`No se pudo pedir: ${lost ? 'no llegó la respuesta del servidor' : err.message}`);
      reopen({ ...asked, retry: { text, app, repo, error } });
    }
  };
  const cancel = () => {
    close();
  };

  return createPortal(
    <div id="layer">
      <div
        className="scrim"
        onClick={(e) => {
          if ((e.target as HTMLElement).classList.contains('scrim')) cancel();
        }}
      >
        <div
          className="dlg"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dlg-t"
          onKeyDown={(e) => {
            // Anywhere in the dialog, as long as the button could be pressed.
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !disabled) {
              e.preventDefault();
              void send();
            }
          }}
        >
          <h2 id="dlg-t">{action.label}</h2>
          <p className="help">{action.help}</p>
          {assigning && <DelegateCheck check={check} tracker={tracker} />}
          {action.apps && (
            <label className="field">
              <span>App</span>
              <select id="dlg-app" value={app} onChange={(e) => setApp(e.target.value)}>
                {action.apps.map((a) => (
                  <option key={a} value={a}>
                    {a}
                    {a === action.app && action.appNote ? ` · ${action.appNote}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {action.repos && <RepoPick repos={action.repos} value={repo} onPick={setRepo} />}
          {action.linked && (
            <LinkedPick
              linked={action.linked}
              legend={action.id === 'replace-pr' ? 'Cuál reemplazar' : 'Cuál'}
              value={old}
              onPick={setOld}
              refOf={change.ref}
            />
          )}
          {assigning && (!action.repos || repo) && <DelegatePick item={asked.item} repo={action.repos ? repo : v.item.repo} onBase={setBase} onRun={setRun} />}
          {action.prs && <PrPick prs={action.prs} repo={v.item.repo} words={change} value={linked} onPick={setLinked} inputRef={pick} />}
          {action.text && (
            <label className="field">
              <span>{action.text.label}</span>
              <textarea
                id="dlg-text"
                ref={first}
                rows={4}
                maxLength={4000}
                placeholder={action.text.placeholder}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          )}
          {action.id === 'preview' && <PreviewVarsField item={asked.item} draft={vars.draft} onChange={vars.setDraft} />}
          <div className="prev">
            <div className="lbl" id="dlg-said">
              {said}
            </div>
            <div
              className="md"
              id="dlg-prev"
              hidden={
                !preview || action.direct || Boolean(action.opens) || (action.target === undefined && (FROM_TRACKER.has(action.id) || LINKS.has(action.id)))
              }
              dangerouslySetInnerHTML={{ __html: markdown.html(preview, v.item.repo) }}
            />
          </div>
          <p className="bad" id="dlg-err" hidden={!error}>
            {error ?? ''}
          </p>
          <div className="foot-d">
            <span className="kbd-hint">
              <kbd>Ctrl</kbd> <kbd>Enter</kbd> para {hintVerb(action)}
            </span>
            <button
              className={`btn-s ${action.id === 'close-issue' || action.id === 'discard-work' ? 'danger-solid' : 'primary'}`}
              id="dlg-yes"
              ref={action.text ? undefined : first}
              disabled={disabled}
              onClick={() => void send()}
            >
              {confirmLabel(action)}
            </button>
            <button className="btn-s" id="dlg-no" onClick={cancel}>
              {action.id === 'cancel-run' ? 'Volver' : 'Cancelar'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
