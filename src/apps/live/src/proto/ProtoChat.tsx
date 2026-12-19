import { useEffect, useLayoutEffect, useState } from 'react';
import { Composer } from '@ui/components/conversation/Composer.js';
import type { ProtoChatView } from '@apps/api/dashboard/spec-live.js';
import { LiveThread } from '../chat/LiveThread.js';
import { Panel, PickButton, Picked, Pill, useFrame } from '../chat/Panel.js';
import { keptLayout, showLayout, toParent, type Layout, type Pick } from '../frame.js';

// «Ajustar en vivo» a spec's prototype (#931), in an iframe over the
// prototype: the issue's conversation, the same one the dashboard's column
// shows, with its spec. What's asked here goes in it, and is a change of
// this prototype: a new version, and the page around loads again. It hears
// the conversation as it changes (<api>/events) and asks by <api>/ask.

// What was being written when the page loaded again, with a new version.
interface Draft {
  text: string;
  picked: Pick | null;
}

const draftKey = (api: string) => `ronin-live:${api}`;

function keptDraft(api: string): Draft {
  const kept = JSON.parse(sessionStorage.getItem(draftKey(api)) ?? 'null') as Draft | null;
  sessionStorage.removeItem(draftKey(api));

  return { text: kept?.text ?? '', picked: kept?.picked ?? null };
}

// `shownVersion`: the prototype's, in the page around; 0 when it doesn't say.
export function ProtoChat({ api, shownVersion }: { api: string; shownVersion: number }) {
  const layoutKey = `ronin-live-layout:${api}`;
  const [view, setView] = useState<ProtoChatView | null>(null);
  const [lost, setLost] = useState(false);
  const [layout, setLayout] = useState<Layout>(() => keptLayout(layoutKey) ?? { open: false, left: false });
  const [draft, setDraft] = useState<Draft>(() => keptDraft(api));
  const [picking, setPicking] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => showLayout(layoutKey, layout), [layoutKey, layout]);
  useEffect(() => {
    const source = new EventSource(`${api}/events`);
    source.onmessage = (event) => {
      setView(JSON.parse(String(event.data)) as ProtoChatView);
      setLost(false);
    };
    source.onerror = () => setLost(true);

    return () => source.close();
  }, [api]);

  // A newer version than the page around: it loads again, and what was being written stays.
  const newer = shownVersion > 0 && (view?.proto.version ?? 0) > shownVersion;
  useEffect(() => {
    if (!newer || sending) return;

    sessionStorage.setItem(draftKey(api), JSON.stringify(draft));
    toParent({ type: 'reload' });
  }, [api, newer, sending, draft]);

  const writes = Boolean(view?.edits);
  const togglePick = () => {
    toParent({ type: picking ? 'pick-stop' : 'pick-start' });
    setPicking(!picking);
  };
  const open = () => setLayout((l) => ({ ...l, open: true }));
  useFrame({ writes, picking, togglePick, setPicking, setPicked: (picked) => setDraft((d) => ({ ...d, picked })), open });

  if (!layout.open || !view) {
    const working = view?.working ?? false;

    return <Pill say={working ? 'ronin está trabajando' : 'Chat con ronin'} working={working} onOpen={open} />;
  }

  const ask = async () => {
    const asked = draft;
    setDraft({ text: '', picked: null });
    setSending(true);
    const refused = await send(api, asked);
    setSending(false);
    setError(refused);
    if (refused) setDraft(asked);
  };
  const { proto } = view;

  return (
    <Panel
      title={`Prototipo ${proto.n}`}
      sub={[`spec de ${proto.issue}`, `v${proto.version}`, !writes && 'solo lectura'].filter(Boolean).join(' · ')}
      onLayout={setLayout}
      link={
        <button type="button" className="ib" title="Volver al spec" aria-label="Volver al spec" onClick={() => toParent({ type: 'back-spec' })}>
          ↩
        </button>
      }
    >
      <LiveThread
        talk={view}
        me={view.me}
        hello={
          writes
            ? 'Pide un cambio y lo ves aquí en unos segundos. La conversación es la del tablero: lo que se escribe en uno se ve en el otro.'
            : 'Todavía nadie escribió en esta conversación.'
        }
        writes={writes}
        lost={lost}
        onChanged={() => {}}
      />
      {writes ? (
        <div className="lc-ft">
          <Composer
            text={draft.text}
            onText={(text) => setDraft((d) => ({ ...d, text }))}
            onSend={() => void ask()}
            sendKey="enter"
            placeholder={view.working ? 'Pide el siguiente: va cuando termine este' : 'Pide un cambio en el prototipo…'}
            label="Mensaje para ronin"
            disabled={sending}
            canSend={draft.text.trim().length > 0}
            error={error}
            files={draft.picked && <Picked pick={draft.picked} onUnpick={() => setDraft((d) => ({ ...d, picked: null }))} />}
            actions={<PickButton picking={picking} onPick={togglePick} />}
          />
        </div>
      ) : (
        <div className="lc-ro">
          {view.closed
            ? 'Este spec ya terminó: el prototipo queda como está.'
            : 'Pedir cambios al prototipo es de quien puede escribir en el repositorio. La conversación se lee entera.'}
        </div>
      )}
    </Panel>
  );
}

// The change asked for; why it couldn't go, in the API's words, or null.
async function send(api: string, { text, picked }: Draft): Promise<string | null> {
  try {
    const res = await fetch(`${api}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ronin-Live': '1' },
      body: JSON.stringify({ text: text.trim(), pick: picked }),
    });
    if (res.ok) return null;

    const out = (await res.json().catch(() => null)) as { error?: string } | null;

    return out?.error ?? 'No se pudo. Se puede volver a intentar.';
  } catch {
    return 'Se perdió la conexión con el chat. Se puede volver a intentar.';
  }
}
