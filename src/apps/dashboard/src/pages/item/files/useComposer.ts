import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { client, ok, type ItemCommand } from '@apps/dashboard/src/api.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import { showCommand } from '@apps/dashboard/src/pages/item/Commands.js';
import { linesForSuggestion, SENDING, type PrFile } from './diff.js';
import { filesCaps, rereadFiles, type FilesRead } from './model.js';
import { withThreads, type FilesApi } from './useFilesApi.js';
import type { Composing } from './types.js';

// Comments on their way (#368), numbered for their stand-in ids.
let sendingCount = 0;

interface Args {
  key: string;
  repo: string;
  decidable: boolean | undefined;
  w: Words;
  read: FilesRead | undefined;
  comp: Composing | null;
  setComp(c: Composing | null): void;
  api: FilesApi;
  files: PrFile[];
}

// Writing a comment: opening the composer with the focus in it, sending it
// out at once or into the person's review, a suggestion, or asking ronin.
export function useComposer({ key, repo, decidable, w, read, comp, setComp, api, files }: Args) {
  const shell = useShell();
  const session = useSession();
  const qc = useQueryClient();
  const { action, failed, optimistic } = api;
  const data = read?.data;
  const box = useRef<HTMLTextAreaElement>(null);
  const focusBox = useRef(false);
  // The composer takes the focus when it opens, the end of its text
  // selected, and still showing its start (a suggestion added below what was written).
  useLayoutEffect(() => {
    const el = box.current;
    if (!focusBox.current || !el) return;
    focusBox.current = false;
    const top = el.scrollTop;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop = top;
  });

  // A change asked of ronin from a line, a range or a file (#491): straight
  // to it, with where it is, without going through GitHub or the review.
  const askRonin = async () => {
    const c = comp;
    if (!c || c.sending || c.reply || c.edit) return;
    if (!c.text.trim()) return setComp({ ...c, error: 'Falta escribir qué debería cambiar ronin.' });
    setComp({ ...c, sending: 'ronin', error: null });
    const spot = c.subject === 'line' ? { side: c.side, line: c.line, ...(c.startLine ? { startLine: c.startLine } : {}) } : {};
    try {
      const sent = (await ok(
        client.api.items[':id'].decision.$post({
          param: itemParam(key),
          json: { decision: 'adjust-line', text: c.text.trim(), path: c.path, subject: c.subject, ...spot },
        }),
      )) as { url?: string; command?: ItemCommand };
      setComp(null);
      if (sent.command) showCommand(key, sent.command);
      shell.toast(
        sent.command ? 'Se lo pediste a ronin: empieza ahora y responde en el Historial.' : `Listo: se lo pediste a ronin en ${w.change.the}.`,
        sent.url,
      );
    } catch (e) {
      if (!failed(e)) setComp({ ...c, sending: false, error: `No se pudo: ${(e as Error).message}` });
    }
  };

  const openComposer = (spot: Omit<Composing, 'text' | 'preview'> & { text?: string }) => {
    // Re-opening on the same spot keeps what was written.
    const text = comp && !comp.sending && !comp.edit ? comp.text : '';
    setComp({ text, preview: false, ...spot });
    focusBox.current = true;
  };

  // `mode`: now (out at once), review (into the person's pending review, started if needed), edit (a pending one).
  const send = async (how?: 'now' | 'review' | 'edit') => {
    const c = comp;
    if (!c || c.sending || !data) return;
    const m = how ?? (c.edit ? 'edit' : filesCaps(repo).review ? 'review' : 'now');
    if (!c.text.trim()) return setComp({ ...c, error: 'Falta el texto.' });
    const rev = m === 'review' ? { review: true } : {};
    const body = c.edit
      ? { action: 'pending-edit', commentId: c.edit, text: c.text }
      : c.reply
        ? { action: 'reply', commentId: c.commentId, text: c.text, ...rev }
        : {
            action: 'comment',
            path: c.path,
            commitId: data.headSha,
            subject: c.subject,
            text: c.text,
            ...rev,
            ...(c.subject === 'line' ? { side: c.side, line: c.line, ...(c.startLine ? { startLine: c.startLine } : {}) } : {}),
          };
    const started = m === 'review' && !read?.review;
    const shown = clickTimer('archivos');
    // Out at once (#368): in its thread, or as a thread of its own on its
    // line, as being sent; the composer closes, and comes back with the text
    // if GitHub says no. What goes into the person's own review waits, as before.
    if (m === 'now') {
      setComp(null);
      const n = ++sendingCount;
      const comment = { id: `${SENDING}${n}`, author: session.me, body: c.text, createdAt: new Date().toISOString(), url: '' };
      const add = (all: FilesRead['data']['threads']) =>
        c.reply
          ? all.map((t) => (t.id === c.reply ? { ...t, comments: [...t.comments, comment] } : t))
          : [
              ...all,
              {
                id: `${SENDING}${n}`,
                path: c.path ?? '',
                subject: c.subject ?? 'file',
                side: c.side ?? 'RIGHT',
                line: c.line ?? null,
                startLine: c.startLine ?? null,
                originalLine: c.line ?? null,
                isResolved: false,
                isOutdated: false,
                url: `${SENDING}${n}`,
                comments: [comment],
              },
            ];
      try {
        const posted = await optimistic(
          (r) => withThreads(r, add),
          () => action(body),
        );
        shell.toast(c.reply ? 'Respondiste en el hilo.' : `Comentaste en ${w.change.the}.`, posted?.url);
        shown(rereadFiles(qc, shell, key));
      } catch (e) {
        if (failed(e)) return;
        shell.toast(`No se publicó el comentario: ${(e as Error).message}`);
        setComp({ ...c, sending: false, error: `No se pudo: ${(e as Error).message}` });
      }
      return;
    }
    setComp({ ...c, sending: m, error: null });
    try {
      await action(body);
      setComp(null);
      shell.toast(
        m === 'edit'
          ? 'Guardado en tu revisión.'
          : started
            ? `Empezaste una revisión: nadie la ve hasta que la mandes${decidable ? ' con Ajustar' : ''}.`
            : 'Sumado a tu revisión.',
      );
      shown(rereadFiles(qc, shell, key));
    } catch (e) {
      if (failed(e)) return;
      setComp({ ...c, sending: false, error: `No se pudo: ${(e as Error).message}` });
    }
  };

  const focus = () => {
    focusBox.current = true;
  };

  // The lines commented on, as they are, for the person to change.
  const suggest = () => {
    const c = comp;
    const file = c && files.find((f) => f.path === c.path);
    if (!c || !file || c.line === undefined) return;
    setComp({
      ...c,
      text: `${c.text.trim() ? `${c.text.replace(/\s+$/, '')}\n\n` : ''}\`\`\`suggestion\n${linesForSuggestion(file, { line: c.line, startLine: c.startLine }).join('\n')}\n\`\`\`\n`,
      preview: false,
    });
    focusBox.current = true;
  };

  return { box, askRonin, openComposer, send, focus, suggest };
}
