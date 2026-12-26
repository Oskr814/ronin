import { useState } from 'react';
import { attach } from '@ui/images.js';
import { Composer } from '@ui/components/conversation/Composer.js';

// The box of a request's conversation (#1467): the text and its images, up
// to four. `onSend` says whether it went, and then the box empties.
export function Box({
  placeholder,
  label,
  sending,
  error,
  setError,
  onSend,
}: {
  placeholder: string;
  label: string;
  sending: boolean;
  error: string | null;
  setError: (error: string | null) => void;
  onSend: (text: string, images: string[]) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const add = async (files: File[]) => {
    const { pending, error: problem } = await attach(images, files);
    setImages(pending);
    setError(problem);
  };
  const send = async () => {
    if (!(await onSend(text.trim(), images))) return;

    setText('');
    setImages([]);
  };

  return (
    <Composer
      id="chat-text"
      text={text}
      onText={setText}
      onSend={() => void send()}
      sendKey="enter"
      placeholder={placeholder}
      label={label}
      maxLength={4000}
      disabled={sending}
      canSend={Boolean(text.trim() || images.length)}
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
