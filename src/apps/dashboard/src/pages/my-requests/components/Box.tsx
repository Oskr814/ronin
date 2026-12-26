import { attach } from '@ui/images.js';
import { Composer } from '@ui/components/conversation/Composer.js';
import { keepDraft, useDraft } from '../draft.js';

// The box of a request's conversation (#1467): the text and its images, up
// to four, kept by `draftKey` while the person is elsewhere. `onSend` says
// whether it went, and then the box empties. `onStop`: ronin is at it, and
// with nothing written the round button stops it. `onEdit`: the message just
// sent can come back, with Esc.
export function Box({
  draftKey,
  placeholder,
  label,
  sending,
  blocked = false,
  error,
  setError,
  onSend,
  onStop,
  onEdit,
}: {
  draftKey: string;
  placeholder: string;
  label: string;
  sending: boolean;
  // It's written, and can't go yet.
  blocked?: boolean;
  error: string | null;
  setError: (error: string | null) => void;
  onSend: (text: string, images: string[]) => Promise<boolean>;
  onStop?: (() => void) | undefined;
  onEdit?: (() => void) | undefined;
}) {
  const { text, images } = useDraft(draftKey);
  const setImages = (next: string[]) => keepDraft(draftKey, { text, images: next });
  const add = async (files: File[]) => {
    const { pending, error: problem } = await attach(images, files);
    setImages(pending);
    setError(problem);
  };
  const send = async () => {
    if (!(await onSend(text.trim(), images))) return;

    keepDraft(draftKey, { text: '', images: [] });
  };

  return (
    <Composer
      id="chat-text"
      text={text}
      onText={(next) => keepDraft(draftKey, { text: next, images })}
      onSend={() => void send()}
      sendKey="enter"
      placeholder={placeholder}
      label={label}
      maxLength={4000}
      disabled={sending}
      canSend={!blocked && Boolean(text.trim() || images.length)}
      {...(onStop ? { onStop, stopTitle: 'Detener la respuesta' } : {})}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !onEdit) return;

        e.preventDefault();
        onEdit();
      }}
      onFiles={(files) => void add(files)}
      accept="image/png,image/jpeg,image/webp,image/gif"
      attachLabel="Adjuntar capturas"
      error={error}
      files={
        images.length > 0 && (
          <div className="pend">
            {images.map((src, i) => (
              <span key={i}>
                <img src={src} alt={`Captura adjunta ${i + 1}`} />
                <button type="button" aria-label={`Quitar la captura ${i + 1}`} onClick={() => setImages(images.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )
      }
    />
  );
}
