import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { firstName, type Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { Composer } from '@ui/components/conversation/Composer.js';

// Escribirle a la persona (#353): while the team has the request and until
// it closes, someone with the repo's actions writes to whoever asked, with
// text and images. The person sees it signed «Equipo de desarrollo», in
// the portal and by mail, and can answer; ronin doesn't read either. The
// box is the conversation's (#964).

const TEAM_HELD = ['awaiting-dev', 'approved', 'fixing', 'big'];
const MAX_IMAGES = 4;
const MAX_BYTES = 5 * 1024 * 1024;

const dataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

export function TeamWrite({ d }: { d: Detail }) {
  const shell = useShell();
  const session = useSession();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!TEAM_HELD.includes(d.status) || !session.can(d.repo, 'acciones')) return null;
  const who = firstName(d.person);

  const add = async (files: File[]) => {
    const next = [...images];
    for (const file of files) {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return setError('Solo imágenes PNG, JPG, WebP o GIF.');
      if (file.size > MAX_BYTES) return setError('Cada imagen puede pesar hasta 5 MB.');
      if (next.length >= MAX_IMAGES) return setError(`Hasta ${MAX_IMAGES} imágenes por mensaje.`);
      next.push(await dataUrl(file));
    }
    setError(null);
    setImages(next);
  };
  const send = async () => {
    if (sending || (!text.trim() && !images.length)) return;
    setSending(true);
    setError(null);
    try {
      const written = await ok(client.api.requests[':n'].messages.$post({ param: { n: String(d.number) }, json: { text: text.trim(), images } }));
      queryClient.setQueryData(['request', d.number], written);
      setText('');
      setImages([]);
      shell.toast(`Le escribiste a ${who}: le llega en el portal y por correo.`);
    } catch (e) {
      setSending(false);
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo: ${(e as Error).message}`);
    }
    setSending(false);
  };

  return (
    <Composer
      id="team-text"
      text={text}
      onText={setText}
      onSend={() => void send()}
      sendKey="ctrl-enter"
      placeholder={`Una pregunta, un aviso… ${who} lo ve firmado «Equipo de desarrollo».`}
      label={`Escribirle a ${who}`}
      sendLabel={`Enviar a ${who}`}
      disabled={sending}
      canSend={Boolean(text.trim() || images.length)}
      maxLength={4000}
      onFiles={(files) => void add(files)}
      accept="image/png,image/jpeg,image/webp,image/gif"
      attachLabel={`Adjuntar imágenes, hasta ${MAX_IMAGES}`}
      files={
        images.length > 0 && (
          <div className="pend">
            {images.map((src, i) => (
              <span key={i}>
                <img src={src} alt={`Imagen adjunta ${i + 1}`} />
                <button aria-label="Quitar imagen" onClick={() => setImages(images.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )
      }
      error={error}
      hint={`Le llega en el portal y por correo${d.issue ? `, y queda copiado en el issue #${d.issue.number}` : ''}. El agente no lo lee.`}
    />
  );
}
