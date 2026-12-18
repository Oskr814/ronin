import { useContext, useEffect, useRef, useState, type ReactElement } from 'react';
import { showDoc, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import { sendSpecMessage, specKey } from '@apps/dashboard/src/lib/spec.js';
import { client, ok, type ItemCommand } from '@apps/dashboard/src/api.js';
import { itemParam } from '../model.js';
import { showCommand } from '../Commands.js';
import { rereadFiles } from './model.js';
import { AskContext } from './companion.js';
import {
  clearComments,
  commentsMessage,
  KIND_HINT,
  KIND_LABEL,
  readyComments,
  removeComment,
  updateComment,
  useDraftComments,
  type CommentKind,
  type DraftComment,
} from '@apps/dashboard/src/lib/draft-comments.js';

// Comments on a spec's draft (#772): the menu over a selection or a line,
// each comment where it was made, and the bar that sends them together.

const ICON: Record<CommentKind | 'copy', ReactElement> = {
  comment: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12z" />
    </svg>
  ),
  change: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 20l4-1 11-11-3-3L5 16z" />
      <path d="M14 6l3 3" />
    </svg>
  ),
  ask: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6" />
      <path d="M12 17.5h.01" />
    </svg>
  ),
  copy: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </svg>
  ),
};

export const KindIcon = ({ kind }: { kind: CommentKind }) => ICON[kind];

// Where the menu shows, relative to the card, and what it's about.
export interface MenuAt {
  x: number;
  y: number;
  quote: string;
  // Without it, the menu only copies or sums it to the chat.
  start?: (kind: CommentKind) => void;
  // The lines, to the chat with ronin (#1080): Ctrl L.
  chat?: () => void;
}

export function CommentMenu({ at, close }: { at: MenuAt; close: () => void }) {
  const shell = useShell();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      // The click that ends a selection isn't one away from it.
      if (window.getSelection()?.toString().trim()) return;
      close();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (at.chat && e.key.toLowerCase() === 'l' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        at.chat();
        close();
      }
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [close, at]);
  const pick = (kind: CommentKind) => {
    window.getSelection()?.removeAllRanges();
    at.start?.(kind);
    close();
  };

  return (
    <div ref={box} className="dc-menu" role="toolbar" aria-label="Sobre lo seleccionado" style={{ left: at.x, top: at.y }}>
      {at.chat && (
        <button
          type="button"
          className="dc-chat"
          title="Sumar estas líneas a la conversación con ronin"
          onClick={() => {
            window.getSelection()?.removeAllRanges();
            at.chat?.();
            close();
          }}
        >
          + A la conversación <kbd>Ctrl L</kbd>
        </button>
      )}
      {(at.start ? (['comment', 'change', 'ask'] as const) : []).map((k) => (
        <button
          key={k}
          type="button"
          data-tip={k === 'comment' ? 'Comentar' : KIND_LABEL[k]}
          aria-label={k === 'comment' ? 'Comentar' : KIND_LABEL[k]}
          onClick={() => pick(k)}
        >
          {ICON[k]}
        </button>
      ))}
      <button
        type="button"
        className="sep"
        data-tip="Copiar"
        aria-label="Copiar"
        onClick={() => {
          void navigator.clipboard?.writeText(at.quote).then(
            () => shell.toast('Copiado.'),
            () => shell.toast('No se pudo copiar.'),
          );
          close();
        }}
      >
        {ICON.copy}
      </button>
    </div>
  );
}

// What the API takes: MAX_PR_QUESTION and MAX_CHANGE_REQUEST in domains/review.
const MAX_QUESTION = 4000;
const MAX_CHANGE = 2000;

export function CommentCard({ item, c }: { item: string; c: DraftComment }) {
  const [text, setText] = useState(c.text);
  // On a PR, a question goes right away to its companion (#898), and its answer shows where it was asked.
  const asking = useContext(AskContext);
  // A change too (part 6): ronin makes it in the PR's workshop, not pushed until it's sent.
  const now = (c.kind === 'ask' || c.kind === 'change') && asking ? asking : null;
  const changing = c.kind === 'change';
  const [sending, setSending] = useState(false);
  const save = () => {
    if (!text.trim() || sending) return;
    if (!now) return updateComment(item, c.id, { text: text.trim(), editing: false });

    setSending(true);
    const to = c.at.line ?? null;
    const from = c.at.mode === 'code' ? (c.at.from ?? to) : to;
    void (changing ? now.change : now.ask)({ path: c.file, from, to, quote: c.quote }, text.trim()).then((sent) => {
      setSending(false);
      if (sent) removeComment(item, c.id);
    });
  };
  const head = (
    <div className="top">
      <span className="kind">
        {ICON[c.kind]}
        {KIND_LABEL[c.kind]}
      </span>
      <span>{c.where}</span>
      {!c.editing && <span className="pend">· pendiente</span>}
      {!c.editing && (
        <span className="acts">
          <button type="button" onClick={() => updateComment(item, c.id, { editing: true })}>
            Editar
          </button>
          <button type="button" onClick={() => removeComment(item, c.id)}>
            Borrar
          </button>
        </span>
      )}
    </div>
  );

  return (
    <div className="dc-card" data-comment={c.id}>
      {head}
      {/* On code lines the card sits right under the selection: «líneas 42–56» is enough. */}
      {c.quote && c.at.mode !== 'code' && <blockquote>{c.quote}</blockquote>}
      {c.editing ? (
        <>
          <textarea
            autoFocus
            value={text}
            maxLength={now ? (changing ? MAX_CHANGE : MAX_QUESTION) : undefined}
            aria-label={KIND_LABEL[c.kind]}
            placeholder={KIND_HINT[c.kind]}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                save();
              }
              if (e.key === 'Escape') c.text ? updateComment(item, c.id, { editing: false }) : removeComment(item, c.id);
            }}
          />
          <div className="row">
            <span className="m">
              {now
                ? changing
                  ? 'ronin lo hace en el taller y la preview lo muestra; nada se sube hasta que lo envíes'
                  : null
                : 'Queda pendiente hasta que lo envíes con los demás'}
            </span>
            <button type="button" className="btn-s" onClick={() => (c.text ? updateComment(item, c.id, { editing: false }) : removeComment(item, c.id))}>
              Cancelar
            </button>
            <button type="button" className="btn-s primary" disabled={!text.trim() || sending} onClick={save}>
              {now
                ? changing
                  ? sending
                    ? 'Pidiendo…'
                    : 'Pedir el cambio'
                  : sending
                    ? 'Preguntando…'
                    : 'Preguntar'
                : c.text
                  ? 'Guardar'
                  : 'Agregar comentario'}
            </button>
          </div>
        </>
      ) : (
        <div className="txt">{c.text}</div>
      )}
    </div>
  );
}

// The comments ready to go, sent together as one message of the conversation.
// While ronin answers they still go: they wait for its next turn, like any message.
export function CommentsBar({ item, session }: { item: string; session: string }) {
  const shell = useShell();
  const all = useDraftComments(item);
  const ready = readyComments(all);
  const [sending, setSending] = useState(false);
  const send = async () => {
    if (!ready.length || sending) return;
    setSending(true);
    try {
      await sendSpecMessage(session, commentsMessage(ready), []);
      clearComments(item);
      void queryClient.invalidateQueries({ queryKey: specKey(item) });
      shell.toast(`Listo: ronin responde ${ready.length === 1 ? 'tu comentario' : `tus ${ready.length} comentarios`} en la pestaña Issue.`);
      showDoc(item, 'issue');
    } catch (e) {
      shell.toast(`No se pudieron enviar los comentarios: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };
  useEffect(() => {
    if (!ready.length) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).closest('textarea')) return;
      e.preventDefault();
      void send();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });
  if (!ready.length) return null;
  const files = new Set(ready.map((c) => c.file.split('/').pop()));

  return (
    <div className="dc-bar" role="region" aria-label="Comentarios para ronin">
      <span className="dot warn" />
      <span>
        <b>
          {ready.length} {ready.length === 1 ? 'comentario' : 'comentarios'}
        </b>{' '}
        para ronin, en {files.size === 1 ? [...files][0] : 'el borrador'}
      </span>
      <span className="end">
        <span className="m">
          <kbd>Ctrl</kbd> <kbd>Enter</kbd>
        </span>
        <button type="button" className="btn-s" disabled={sending} onClick={() => clearComments(item)}>
          Descartar
        </button>
        <button type="button" className="btn-s primary" disabled={sending} onClick={() => void send()}>
          {sending ? 'Enviando…' : 'Enviar a ronin'}
        </button>
      </span>
    </div>
  );
}

// On a PR (#796): the comments ready to go, sent together as the person's
// review on GitHub. ronin answers the questions and does the changes, each
// in its thread, in one run.
export function PrCommentsBar({ item }: { item: string }) {
  const shell = useShell();
  const all = useDraftComments(item);
  const ready = readyComments(all);
  const [sending, setSending] = useState(false);
  const send = async () => {
    if (!ready.length || sending) return;
    setSending(true);
    try {
      const notes = ready.map((c) => {
        const line = c.at.line;
        return { kind: c.kind, path: c.file, quote: c.quote, text: c.text.trim(), ...(line !== undefined ? { line, side: 'RIGHT' } : {}) };
      });
      const sent = (await ok(client.api.items[':id'].decision.$post({ param: itemParam(item), json: { decision: 'notes', notes } }))) as {
        url?: string;
        command?: ItemCommand;
      };
      clearComments(item);
      if (sent.command) showCommand(item, sent.command);
      const toRonin = ready.filter((c) => c.kind !== 'comment').length;
      shell.toast(
        toRonin
          ? `Listo: tus comentarios están en tu review, y ronin responde ${toRonin === 1 ? 'el pedido' : `los ${toRonin} pedidos`} en sus hilos.`
          : 'Listo: tus comentarios están en tu review.',
        sent.url,
      );
      void rereadFiles(queryClient, shell, item);
    } catch (e) {
      shell.toast(`No se pudieron enviar los comentarios: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };
  useEffect(() => {
    if (!ready.length) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).closest('textarea')) return;
      e.preventDefault();
      void send();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });
  if (!ready.length) return null;
  const toRonin = ready.filter((c) => c.kind !== 'comment').length;

  return (
    <div className="dc-bar" role="region" aria-label="Comentarios para enviar">
      <span className="dot warn" />
      <span>
        <b>
          {ready.length} {ready.length === 1 ? 'comentario' : 'comentarios'}
        </b>{' '}
        para tu review{toRonin ? `, ${toRonin === 1 ? 'uno' : toRonin} para ronin` : ''}
      </span>
      <span className="end">
        <span className="m">
          <kbd>Ctrl</kbd> <kbd>Enter</kbd>
        </span>
        <button type="button" className="btn-s" disabled={sending} onClick={() => clearComments(item)}>
          Descartar
        </button>
        <button type="button" className="btn-s primary" disabled={sending} onClick={() => void send()}>
          {sending ? 'Enviando…' : 'Enviar'}
        </button>
      </span>
    </div>
  );
}
