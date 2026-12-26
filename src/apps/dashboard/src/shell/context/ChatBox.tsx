import { useEffect, useRef, useState } from 'react';
import { useSession } from '@apps/dashboard/src/shell/hooks.js';
import { askSession, attachRefusal, chatKey, chooseChat, pendingMessage, sendChat, stopChat, type ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { Composer } from '@ui/components/conversation/Composer.js';
import { fileSize } from '@ui/components/conversation/types.js';
import { queryClient, S } from '../state.js';
import { chatStarted, focusText } from '../state/chat.js';
import { requestOf } from '../state/chat-item.js';
import { chatRefs, refKey, setChatRefs } from '@apps/dashboard/src/lib/chat/refs.js';
import { chatDraft, draftFills, keepDraft, returnToBox } from '@apps/dashboard/src/lib/chat/draft.js';
import { canEdit, editSent, hold } from '@apps/dashboard/src/lib/chat/held.js';
import { AgentOut } from './AgentOut.js';
import { asksFirst, SwitchCard } from './SwitchCard.js';
import { ChatMeta } from './ChatMeta.js';
import { ChatUnsent } from './ChatUnsent.js';
import { RefChips } from './RefChips.js';
import { slashItems, slashKey, slashMatches, slashOf, SlashMenu, type SessionAsk, type SlashItem } from './Slash.js';

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// The box at the foot of the chat (#1078): Ctrl+Enter sends; while ronin
// answers the person and nothing is written, the round button stops it.
// The message shows at once and is replaced when the conversation is read
// again; if it doesn't go, the box gets it back with the API's reason, and
// sent again it keeps its id, so the server doesn't take it twice. For a
// moment it can be taken back, with Esc (lib/chat/held.ts). «/» at
// the start lists the skills (Slash.tsx). Under it, the line with where
// ronin is and how it runs (ChatMeta).
export function ChatBox({ item, view }: { item: string | null; view: ChatView }) {
  const me = useSession().me;
  const key = item ?? 'workspace';
  const [text, setText] = useState(() => chatDraft(key));
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [showModels, setShowModels] = useState(0);
  const [slashAt, setSlashAt] = useState(0);
  const failed = useRef<{ id: string; text: string } | null>(null);
  const fills = draftFills();
  useEffect(() => {
    setFiles([]);
    setError(null);
  }, [key]);
  // Another conversation, or the page put something in this box (putInChat).
  useEffect(() => {
    setText(chatDraft(key));
  }, [key, fills]);
  // Before the first workspace there's nowhere to write, whoever it is.
  if (!view.canWrite) return <p className="ctx-ro">{S.snap?.integrations?.none ? 'Falta crear un workspace.' : 'No tienes permiso para escribir aquí.'}</p>;

  const working = view.session.working !== null;
  const refs = chatRefs(item);
  const empty = !text.trim() && !files.length;
  const o = view.options.files;
  const items = slashItems(view);
  const listed = slashMatches(text, items) ?? [];
  const write = (value: string) => {
    setText(value);
    keepDraft(key, value);
  };
  const ask = async (what: SessionAsk) => {
    if (!view.id) return;

    write('');
    try {
      await askSession(view.id, what);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: chatKey(item) });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const submit = async () => {
    if (empty) return;

    const slash = slashOf(text, items);
    if (slash?.item.ask) return ask(slash.item.ask);

    const sent = { text: text.trim(), files, refs };
    const clientId = failed.current?.text === sent.text ? failed.current.id : newId();
    const k = chatKey(item);
    setText('');
    setFiles([]);
    setChatRefs(item, []);
    setError(null);
    keepDraft(key, '');
    queryClient.setQueryData<ChatView>(k, (c) =>
      c
        ? {
            ...c,
            messages: [
              ...c.messages,
              { ...pendingMessage(clientId, me, sent.text, sent.files), ...(refs.length ? { refs } : {}), ...(c.thread ? { part: c.thread.here } : {}) },
            ],
          }
        : c,
    );
    const drop = () => queryClient.setQueryData<ChatView>(k, (c) => (c ? { ...c, messages: c.messages.filter((m) => m.id !== clientId) } : c));
    try {
      const going = sendChat({
        clientId,
        text: slash ? slash.rest : sent.text,
        files: sent.files,
        refs: sent.refs,
        item,
        conversation: item ? null : S.chat.conversation,
        mode: view.session.mode,
        ...(slash ? { skill: slash.item.name } : {}),
        hold: true,
      });
      hold({
        item,
        clientId,
        arrived: going,
        restore: () => {
          drop();
          returnToBox(key, sent.text);
          setChatRefs(item, [...sent.refs, ...chatRefs(item).filter((r) => !sent.refs.some((s) => refKey(s) === refKey(r)))]);
          setFiles((now) => [...sent.files, ...now]);
          void queryClient.invalidateQueries({ queryKey: chatKey(item) });
          focusText();
        },
        // One that didn't go says so by itself, below.
        failed: (e) => setError(e.message),
      });
      const done = await going;
      failed.current = null;
      if (!item) chatStarted(done.conversation);
      void queryClient.invalidateQueries({ queryKey: k });
    } catch (e) {
      failed.current = { id: clientId, text: sent.text };
      drop();
      setText(sent.text);
      setFiles(sent.files);
      setChatRefs(item, sent.refs);
      setError((e as Error).message);
    }
  };
  const stop = async () => {
    if (!view.id) return;

    try {
      await stopChat(view.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const attach = (picked: File[]) => {
    const all = [...files, ...picked];
    const refused = attachRefusal(all, o);
    setError(refused);
    if (!refused) setFiles(all);
  };
  // A skill goes into the box, for what to add; what's asked of the session goes at once.
  const pick = (s: SlashItem) => {
    setSlashAt(0);
    if (s.ask) void ask(s.ask);
    else write(`/${s.name} `);
  };

  // Another agent connection (#1302): at once when it goes on with the session, else asked first.
  // `asked`: the menu closed for the question, and opens again for its models (#1354).
  const switchTo = async (agent: string, asked = false) => {
    setMoving(agent);
    setMoveError(null);
    try {
      await chooseChat(item, { agent });
      setError(null);
      if (asked) setShowModels((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
      setMoveError((e as Error).message);
    } finally {
      setMoving(null);
    }
  };
  // Whether it moves at once.
  const pickAgent = (agent: string) => {
    const asks = asksFirst(view, agent);
    if (asks) setSwitching(agent);
    else void switchTo(agent);

    return !asks;
  };

  return (
    <div className="ctx-foot">
      {view.session.waiting && <p className="ctx-wait">{view.session.waiting}</p>}
      {switching ? (
        <SwitchCard
          view={view}
          agent={switching}
          onCancel={() => setSwitching(null)}
          onSwitch={() => {
            setSwitching(null);
            void switchTo(switching, true);
          }}
        />
      ) : (
        <AgentOut view={view} onPick={pickAgent} />
      )}
      {item && <ChatUnsent item={item} />}
      <SlashMenu list={listed} at={Math.min(slashAt, Math.max(0, listed.length - 1))} onPick={pick} />
      <Composer
        id="chat-text"
        text={text}
        onText={(value) => {
          write(value);
          setSlashAt(0);
        }}
        onSend={() => void submit()}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && canEdit(item)) {
            e.preventDefault();
            void editSent(item);
          } else slashKey(e, listed, Math.min(slashAt, listed.length - 1), setSlashAt, pick);
        }}
        sendKey="enter"
        placeholder={
          refs.length
            ? 'Pregunta o pide algo sobre esto…'
            : view.blocked?.cause === 'needs_info'
              ? 'Responde la pregunta'
              : requestOf(item) !== null
                ? 'Pregunta, o di qué hacer'
                : 'Pregunta o pide un cambio'
        }
        label="Mensaje"
        canSend={!empty}
        {...(working ? { onStop: () => void stop(), stopTitle: 'Detener la respuesta: lo que lleva escrito queda' } : {})}
        {...(o.max > 0
          ? {
              onFiles: attach,
              accept: o.types.join(','),
              attachLabel: `Adjuntar archivos: hasta ${o.max} de ${Math.round(o.maxBytes / 1024 / 1024)} MB`,
            }
          : {})}
        files={
          (files.length > 0 || refs.length > 0) && (
            <>
              <RefChips refs={refs} item={item} removable />
              {files.length > 0 && (
                <div className="att">
                  {files.map((f, i) => (
                    <span key={i} className="att-f">
                      <span className="n">{f.name}</span>
                      <span className="z">{fileSize(f.size)}</span>
                      <button type="button" aria-label={`Quitar ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </>
          )
        }
        error={error}
      />
      <ChatMeta
        item={item}
        view={view}
        onError={setError}
        onAsk={(what) => void ask(what)}
        onAgent={pickAgent}
        moving={moving}
        moveError={moveError}
        showModels={showModels}
      />
    </div>
  );
}
