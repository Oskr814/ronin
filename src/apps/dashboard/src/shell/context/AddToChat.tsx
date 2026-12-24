import { inChat, refKey, toggleChatRef, type ChatRef } from '@apps/dashboard/src/lib/chat/refs.js';

// «+ A la conversación» on a comment of the page (#1080): one click adds it
// to the chat's box, another takes it out.
export function AddToChat({ item, chatRef }: { item: string; chatRef: ChatRef }) {
  const added = inChat(item, refKey(chatRef));

  return (
    <button
      type="button"
      className="addc"
      aria-pressed={added}
      title={added ? 'Quitar de la conversación' : 'Sumar a la conversación'}
      onClick={() => toggleChatRef(item, chatRef)}
    >
      {added ? 'En la conversación' : '+ A la conversación'}
    </button>
  );
}
