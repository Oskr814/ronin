import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { showDoc, type SnapshotItem, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { fileAnchor } from './files/diff.js';
import { ApiError } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import {
  ACCEPT,
  answering,
  attachRefusal,
  MAX_FILES,
  requestSpecPr,
  sendSpecMessage,
  showEarlier,
  size,
  specKey,
  useSpec,
  type SpecConversation,
  type SpecMessage,
  type SpecPrototype,
  type SpecSession,
} from '@apps/dashboard/src/lib/spec.js';
import { evidenceSrc } from '@apps/dashboard/src/lib/md.js';
import { ago, useNow } from '@ui/time.js';
import type { Pair } from '@ui/components/Compare.js';
import { Pairs } from '@apps/dashboard/src/pages/requests/components/Pairs.js';
import { Avatar } from './model.js';
import { SpecWorking } from './SpecWorking.js';

// A spec's conversation in the issue's tab (#772): ronin on the left, the
// team on the right, like a chat; the answers ronin suggests as buttons and
// the sections of the spec it changed under each answer; one indicator
// while it reads or answers. The box below writes to it, with attachments.
// It goes on until the spec's pull request is merged, or someone stops it.

const RONIN = 'ronin';

// What was being written, per issue, while the person is elsewhere.
const drafts = new Map<string, string>();

export function SpecThread({ item }: { item: SnapshotItem }) {
  const { data } = useSpec(item.id);
  const w = useWords()(item.repo);
  const session = data?.session;
  const thread = useRef<HTMLDivElement>(null);
  // Opening the tab while the spec goes on: at its last message, where the conversation is.
  const jumped = useRef(false);
  useEffect(() => {
    if (jumped.current || !session) return;
    jumped.current = true;
    if (session.status === 'closed') return;
    [...(thread.current?.querySelectorAll('.msg') ?? [])].at(-1)?.scrollIntoView({ block: 'end' });
  }, [session]);
  // The earlier ones come in above: what was being read stays where it was.
  const [loading, setLoading] = useState(false);
  const below = useRef<number | null>(null);
  useLayoutEffect(() => {
    const doc = document.getElementById('doc');
    if (below.current === null || !doc || data?.earlier) return;
    doc.scrollTop = doc.scrollHeight - below.current;
    below.current = null;
  }, [data?.earlier]);
  if (!session) return null;
  const messages = data.messages;
  const prototypes = data.prototypes ?? [];
  const earlier = async () => {
    const doc = document.getElementById('doc');
    below.current = doc ? doc.scrollHeight - doc.scrollTop : null;
    setLoading(true);
    await showEarlier(item.id).finally(() => setLoading(false));
  };

  return (
    <section className="conv spec-conv" aria-label="Conversación del spec">
      <h3>
        Spec con ronin <span className="c">{status(session, messages, w.change.ref)}</span>
      </h3>
      <div className="spec-thread" ref={thread}>
        <div className="spec-mark">
          <span>
            <b>{session.requestedBy}</b> pidió un spec{session.appName ? ` · aplicación ${session.appName}` : ''} · {when(session.startedAt)}
          </span>
        </div>
        {data.earlier > 0 && (
          <button type="button" className="spec-earlier" disabled={loading} onClick={() => void earlier()}>
            {loading ? 'Cargando…' : data.earlier === 1 ? 'Ver el mensaje anterior' : `Ver ${data.earlier} mensajes anteriores`}
          </button>
        )}
        {messages.map((m, i) => (
          <Fragment key={m.n}>
            {prototypes
              .filter((p) => p.createdAt <= m.createdAt && (i === 0 || p.createdAt > messages[i - 1]!.createdAt))
              .map((p) => (
                <PrototypeCard key={`p${p.n}`} p={p} session={session} />
              ))}
            <Message m={m} session={session} item={item} last={i === lastAnswer(messages)} />
          </Fragment>
        ))}
        {prototypes
          .filter((p) => !messages.length || p.createdAt > messages.at(-1)!.createdAt)
          .map((p) => (
            <PrototypeCard key={`p${p.n}`} p={p} session={session} />
          ))}
        <End session={session} />
        <Composer item={item} session={session} busy={answering(messages) || session.prState === 'requested' || session.prState === 'opening'} />
      </div>
    </section>
  );
}

function status(session: SpecSession, messages: SpecMessage[], ref: (n: number) => string): string {
  if (session.status === 'closed') return session.outcome === 'merged' ? 'mergeado' : session.outcome === 'failed' ? 'no se pudo' : 'detenido';
  if (session.prState === 'requested' || session.prState === 'opening') return 'ronin lo revisa para abrirlo';
  if (answering(messages)) return 'ronin responde';

  return session.prNumber ? ref(session.prNumber) : 'borrador';
}

// The answer whose suggestions are buttons: ronin's last, while nobody has written after it.
function lastAnswer(messages: SpecMessage[]): number {
  const i = messages.findLastIndex((m) => m.author === RONIN && m.status === 'done');

  return i >= 0 && !messages.slice(i + 1).some((m) => m.author !== RONIN || m.status === 'working') ? i : -1;
}

function Message({ m, session, item, last }: { m: SpecMessage; session: SpecSession; item: SnapshotItem; last: boolean }) {
  if (m.author === RONIN && m.status === 'notice') return <div className="spec-mark note">{m.text}</div>;
  // A spec asked for without saying where to start: the mark above already says who asked.
  if (m.author !== RONIN && !m.text.trim() && !m.attachments.length) return null;
  const mine = m.author !== RONIN;
  const working = m.author === RONIN && m.status === 'working';

  return (
    <div className={`msg${mine ? ' mine' : ''}${m.status === 'failed' ? ' failed' : ''}`} data-n={m.n}>
      {mine ? <Avatar login={m.author} /> : <span className="av ronin">浪</span>}
      <div className="body">
        <div className="who">
          <b>{m.author}</b>
          <span>{when(m.createdAt)}</span>
          {mine && m.status !== 'done' && <span>· {m.status === 'queued' ? 'en cola' : 'ronin lo está leyendo'}</span>}
        </div>
        <div className="bubble">
          {working ? (
            <SpecWorking steps={m.steps} since={m.createdAt} />
          ) : m.text ? (
            <Md text={m.text} repo={item.repo} />
          ) : (
            <span className="m">{mine ? '(sin texto)' : 'La respuesta se cortó antes de terminar.'}</span>
          )}
        </div>
        {m.attachments.length > 0 && (
          <div className="att in">
            {m.attachments.map((a, i) => (
              <a key={i} className="att-f" href={`/api/spec/${encodeURIComponent(session.id)}/attachments/${m.n}/${i}`} target="_blank" rel="noopener">
                <span className="n">{a.name}</span>
                <span className="z">{size(a.size)}</span>
              </a>
            ))}
          </div>
        )}
        {m.changed.length > 0 && (
          <div className="changed">
            Cambió en el spec:{' '}
            {m.changed.map((c, i) => (
              <button key={i} title="Verlo en Archivos" onClick={() => jump(item.id, `${session.specDir}/${c.file}`)}>
                {c.section ? `${c.file} · ${c.section}` : c.file}
              </button>
            ))}
          </div>
        )}
        {last && session.status !== 'closed' && m.suggestions.length > 0 && <Suggestions m={m} item={item} session={session} />}
      </div>
    </div>
  );
}

// A prototype asked for in the conversation (#801): while it's made, that
// it is; then its pairs, to compare, and its draft change; or why it didn't
// come out.
function PrototypeCard({ p, session }: { p: SpecPrototype; session: SpecSession }) {
  const me = useSession();
  const now = useNow();
  const src = (url: string) => evidenceSrc(me.repos, url) ?? url;
  const before = p.shots.filter((s) => s.kind === 'antes');
  const after = p.shots.filter((s) => s.kind === 'despues');
  const pairs: Pair[] = Array.from({ length: Math.max(before.length, after.length) }, (_, i) => ({
    ...(before[i] ? { before: { src: src(before[i]!.url), caption: before[i]!.note ?? '' } } : {}),
    ...(after[i] ? { after: { src: src(after[i]!.url), caption: after[i]!.note ?? '' } } : {}),
  }));
  const going = p.status === 'queued' || p.status === 'running';

  return (
    <div className={`spec-proto ${p.status}`} data-prototype={p.n}>
      <div className="who">
        <b>Prototipo {p.n}</b>
        {p.fromN !== null && <span>· ajusta el {p.fromN}</span>}
        <span>
          · lo pidió {p.requestedBy} · {ago(p.createdAt, now)}
        </span>
      </div>
      {going ? (
        <p className="m">
          <span className="dot live" aria-hidden="true" />{' '}
          {p.status === 'queued' ? 'Espera su turno para levantar la aplicación…' : 'ronin levanta la aplicación y arma el prototipo…'} Tarda unos minutos; la
          conversación sigue mientras tanto.
        </p>
      ) : p.status === 'failed' ? (
        <p className="bad">No salió: {p.error ?? 'no se pudo armar'}. Se puede volver a pedir en la conversación.</p>
      ) : (
        <>
          {p.message && <Md text={p.message} repo={session.repo} />}
          {pairs.length > 0 && <Pairs pairs={pairs} />}
          {p.patchUrl && (
            <a className="link" href={`/api/spec/${encodeURIComponent(session.id)}/prototypes/${p.n}/patch`} target="_blank" rel="noopener">
              Ver el cambio en borrador ↗
            </a>
          )}
        </>
      )}
    </div>
  );
}

// The answers ronin suggests to its question: one sends it as the person's message.
function Suggestions({ m, item, session }: { m: SpecMessage; item: SnapshotItem; session: SpecSession }) {
  const me = useSession();
  const shell = useShell();
  if (!me.can(item.repo, 'acciones')) return null;

  return (
    <div className="spec-chips" aria-label="Respuestas sugeridas">
      {m.suggestions.map((s, i) => (
        <button key={i} className="btn-s" onClick={() => void send(item, session, me.me, s.text, [], shell.toast)}>
          {s.text}
          {s.recommended && <span className="rec"> · recomendada</span>}
        </button>
      ))}
    </div>
  );
}

// To the file in Archivos, once the tab is drawn.
function jump(item: string, path: string): void {
  showDoc(item, 'files');
  let tries = 0;
  const find = () => {
    const card = document.getElementById(fileAnchor(path));
    if (card) card.scrollIntoView({ block: 'start' });
    else if (tries++ < 20) window.setTimeout(find, 100);
  };
  window.setTimeout(find, 0);
}

function End({ session }: { session: SpecSession }) {
  if (session.status !== 'closed') return null;
  const text =
    session.outcome === 'merged'
      ? 'El spec se mergeó: ronin sigue con sus slices en este issue. La conversación queda aquí.'
      : session.outcome === 'failed'
        ? `El spec no se pudo seguir${session.error ? `: ${session.error}` : ''}.`
        : `${session.stoppedBy ?? 'Alguien'} detuvo el spec ${when(session.endedAt ?? session.activeAt)}: el borrador se borró y la conversación queda aquí.`;

  return <div className="spec-closed">{text}</div>;
}

// The person's message at once, as queued, until the conversation is read
// again; if it doesn't go, it leaves and the box gets it back.
async function send(item: SnapshotItem, session: SpecSession, me: string, text: string, files: File[], toast: (text: string) => void): Promise<boolean> {
  const key = specKey(item.id);
  const n = -Date.now();
  const pending: SpecMessage = {
    n,
    author: me,
    text,
    attachments: files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
    status: 'queued',
    steps: [],
    suggestions: [],
    changed: [],
    createdAt: new Date().toISOString(),
    endedAt: null,
  };
  queryClient.setQueryData<SpecConversation>(key, (c) => (c ? { ...c, messages: [...c.messages, pending] } : c));
  try {
    await sendSpecMessage(session.id, text, files);
    void queryClient.invalidateQueries({ queryKey: key });
    return true;
  } catch (e) {
    queryClient.setQueryData<SpecConversation>(key, (c) => (c ? { ...c, messages: c.messages.filter((x) => x.n !== n) } : c));
    toast(`No se pudo mandar el mensaje: ${e instanceof ApiError || e instanceof Error ? e.message : 'vuelve a intentarlo'}`);
    return false;
  }
}

function Composer({ item, session, busy }: { item: SnapshotItem; session: SpecSession; busy: boolean }) {
  const me = useSession();
  const w = useWords()(item.repo);
  const shell = useShell();
  const [text, setText] = useState(() => drafts.get(item.id) ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // The box grows with what's written, up to its max height in the CSS; past it, it scrolls.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [text]);
  useEffect(() => setText(drafts.get(item.id) ?? ''), [item.id]);
  if (session.status === 'closed' || !me.can(item.repo, 'acciones')) return null;

  const empty = !text.trim() && !files.length;
  const openPr = async () => {
    try {
      await requestSpecPr(session.id);
      void queryClient.invalidateQueries({ queryKey: specKey(item.id) });
      shell.toast(`Listo: ronin revisa el spec y abre el ${w.change.one}. Si algo pide una decisión, te lo pregunta aquí.`);
    } catch (e) {
      shell.toast(`No se pudo pedir el ${w.change.one}: ${(e as Error).message}`);
    }
  };
  const submit = async () => {
    if (busy || empty) return;
    const sent = { text: text.trim(), files };
    setText('');
    setFiles([]);
    drafts.delete(item.id);
    if (!(await send(item, session, me.me, sent.text, sent.files, shell.toast))) {
      setText(sent.text);
      setFiles(sent.files);
    }
  };
  const attach = (picked: File[]) => {
    const all = [...files, ...picked];
    const refused = attachRefusal(all);
    setError(refused);
    if (!refused) setFiles(all);
  };

  return (
    <div className={`spec-composer${busy ? ' off' : ''}`}>
      <textarea
        ref={box}
        id="spec-text"
        value={text}
        placeholder={busy ? 'Puedes escribirle cuando termine de responder' : 'Escríbele a ronin sobre el spec'}
        aria-label="Mensaje para ronin sobre el spec"
        onChange={(e) => {
          setText(e.target.value);
          drafts.set(item.id, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
          if (e.key === 'Escape') e.currentTarget.blur();
        }}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files];
          if (pasted.length) attach(pasted);
        }}
      />
      {files.length > 0 && (
        <div className="att">
          {files.map((f, i) => (
            <span key={i} className="att-f">
              <span className="n">{f.name}</span>
              <span className="z">{size(f.size)}</span>
              <button aria-label={`Quitar ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {error && <div className="att-bad">{error}</div>}
      <div className="r">
        <button
          className="btn-s icon"
          title={`Adjuntar archivos: imágenes, PDF, texto, Markdown, CSV o JSON, hasta ${MAX_FILES} de 10 MB`}
          aria-label="Adjuntar archivos"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" />
          </svg>
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            attach([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <span className="m" title="Lo ven todos los del equipo con acciones en el repositorio">
          {session.prNumber ? (
            `Lo que cambie va al ${w.change.one} ${w.change.ref(session.prNumber)} en un commit nuevo`
          ) : (
            <>
              <kbd>Ctrl</kbd> <kbd>Enter</kbd> para enviar
            </>
          )}
        </span>
        {!session.prNumber && !session.prState && session.files.length > 0 && (
          <button className="btn-s" disabled={busy} onClick={() => void openPr()}>
            Abrir el {w.change.one}
          </button>
        )}
        <button className="btn-s primary" disabled={busy || empty} onClick={() => void submit()}>
          Enviar
        </button>
      </div>
    </div>
  );
}
