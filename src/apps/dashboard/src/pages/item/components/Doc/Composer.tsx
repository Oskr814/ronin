import { useEffect, useRef, useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { reread, type SnapshotItem, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { addPending, dropPending, sentPending } from '@apps/dashboard/src/shell/pending.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';

// What's being written under each conversation, per item and tab: kept
// while the person is elsewhere, as GitHub keeps it.
const drafts = new Map<string, string>();

// The box under the conversation (c goes to it), as GitHub has it at the
// end of an issue or a PR: the comment goes out as the person, the same one
// they'd leave there, and ronin reads it as such: with the rest of the
// conversation when it works on it, as a request when it's mentioned.
export function Composer({ item, tab, number }: { item: SnapshotItem; tab: 'issue' | 'pr'; number: number }) {
  const shell = useShell();
  const session = useSession();
  const w = useWords()(item.repo);
  const key = `${item.id}:${tab}`;
  const [text, setText] = useState(drafts.get(key) ?? '');
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(drafts.get(key) ?? ''), [key]);
  // Optimistic (#368): the comment is in the conversation at once, as
  // being sent, and the box is free for the next one. If GitHub doesn't take
  // it, it leaves the conversation and its text comes back to the box.
  const send = async () => {
    const said = text.trim();
    if (!said) return area.current?.focus();
    const shown = clickTimer('comentar');
    const pending = addPending({ repo: item.repo, number, author: session.me, body: said });
    drafts.delete(key);
    setText('');
    try {
      // A refusal makes the client's type of the answer {}: it's written here.
      const { url } = (await ok(client.api.items[':id'].comment.$post({ param: itemParam(item.id), json: { on: tab, text: said } }))) as { url?: string };
      sentPending(pending, url);
      shell.toast(`Listo: comentaste en ${(tab === 'pr' ? w.change : w.issue).ref(number)}.`, url);
      shown(reread(item.id));
    } catch (e) {
      dropPending(pending);
      // Back to the box, unless something else was written there meanwhile.
      if (!drafts.get(key)) {
        drafts.set(key, said);
        setText(said);
      }
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pudo comentar: ${(e as Error).message}`);
    }
  };
  return (
    <div className="composer">
      <textarea
        id="dcomment"
        ref={area}
        rows={3}
        maxLength={4000}
        placeholder={`Comentar en ${tab === 'pr' ? w.change.the : w.issue.the}… ronin lo lee con el resto de la conversación`}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          drafts.set(key, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
          if (e.key === 'Escape') e.currentTarget.blur();
        }}
      />
      <div className="cf">
        <span>
          Comentas como {session.me} en {(tab === 'pr' ? w.change : w.issue).ref(number)}. ronin lo lee con el resto cuando lo trabaja. Para pedirle algo, usa
          Acciones.
        </span>
        <span className="kbd-hint">
          <kbd>Ctrl</kbd> <kbd>Enter</kbd>
        </span>
        <button className="btn-s primary" id="dcomment-send" disabled={!text.trim()} onClick={() => void send()}>
          Comentar
        </button>
      </div>
    </div>
  );
}
