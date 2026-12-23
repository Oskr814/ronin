import { useState, type ReactNode } from 'react';

// The fields of a gateway (#1302): its name, its URL and its key. To add
// one, all three; to edit it, the key only if it changes (it isn't shown
// again). What the gateway answered when it was tried goes under them.

export const GATEWAY_DOCS = 'https://oskr814.github.io/ronin/operar/gateway/';

export interface GatewayDraft {
  name: string;
  url: string;
  key: string;
}

export function GatewayFields({
  initial,
  agent = 'claude',
  editing = false,
  busy,
  error,
  head,
  extra,
  onCancel,
  onSubmit,
}: {
  initial: GatewayDraft;
  // Whose gateway: Claude's speaks Anthropic's API, Codex's OpenAI's.
  agent?: string;
  editing?: boolean;
  busy: boolean;
  error: string | null;
  // What goes above the fields: the step, the title, the choice of how it connects.
  head?: ReactNode;
  // A button of its own next to Cancelar.
  extra?: ReactNode;
  onCancel: () => void;
  onSubmit: (draft: GatewayDraft) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const set = (field: keyof GatewayDraft) => (event: { target: { value: string } }) => setDraft({ ...draft, [field]: event.target.value });
  const missing = !draft.name.trim() || !draft.url.trim() || (!editing && !draft.key.trim());

  return (
    <form
      className="conn-form"
      data-gwform
      onSubmit={(event) => {
        event.preventDefault();
        if (!missing && !busy) onSubmit(draft);
      }}
    >
      {head}
      <label>
        Nombre
        <input
          className="aj-in"
          value={draft.name}
          onChange={set('name')}
          disabled={busy}
          maxLength={60}
          placeholder={agent === 'codex' ? 'Codex · gateway del equipo' : 'Claude · gateway del equipo'}
          data-gwname
        />
      </label>
      <label>
        URL del gateway
        <input
          className="aj-in mono"
          value={draft.url}
          onChange={set('url')}
          disabled={busy}
          placeholder="https://gateway.example.com"
          inputMode="url"
          spellCheck={false}
          data-gwurl
        />
        <small>
          {agent === 'codex' ? 'Uno compatible con la API de OpenAI (Responses).' : 'Uno compatible con la API de Anthropic.'} Hay guías para los más comunes,
          como LiteLLM, en la{' '}
          <a href={GATEWAY_DOCS} target="_blank" rel="noreferrer">
            documentación
          </a>
          .
        </small>
      </label>
      <label>
        Clave
        <input
          className="aj-in mono"
          type="password"
          autoComplete="new-password"
          data-1p-ignore
          data-lpignore="true"
          spellCheck={false}
          value={draft.key}
          onChange={set('key')}
          disabled={busy}
          placeholder={editing ? 'La misma de antes' : 'sk-…'}
          data-gwkey
        />
        <small>La que pide el gateway. ronin la guarda cifrada y no la vuelve a mostrar.</small>
      </label>
      {error ? (
        <div className="conn-err" role="alert">
          {error}
        </div>
      ) : null}
      <div className="acts">
        <button type="button" className="btn-s" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
        {extra}
        <button type="submit" className="btn-s primary" disabled={missing || busy} data-gwsubmit>
          {busy ? 'Probando la conexión…' : editing ? 'Guardar' : 'Conectar'}
        </button>
      </div>
    </form>
  );
}
