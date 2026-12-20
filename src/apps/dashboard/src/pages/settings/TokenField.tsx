import { useRef } from 'react';

// A token to paste. It's sent with Conectar or Enter, never on its change as
// the other fields: a password manager fills it by itself, what it fills
// isn't a token, and each refusal drew it again, empty, to be filled again.
export function TokenField({
  label,
  placeholder,
  disabled = false,
  onSave,
  ...data
}: {
  label: string;
  placeholder: string;
  disabled?: boolean;
  onSave: (el: HTMLInputElement) => void;
  [attr: `data-${string}`]: string | boolean;
}) {
  const field = useRef<HTMLInputElement>(null);

  return (
    <form
      className="aj-token"
      onSubmit={(event) => {
        event.preventDefault();
        if (field.current && !field.current.disabled) onSave(field.current);
      }}
    >
      <input
        ref={field}
        className="aj-in mono"
        type="password"
        autoComplete="new-password"
        data-1p-ignore
        data-lpignore="true"
        spellCheck={false}
        placeholder={placeholder}
        aria-label={label}
        disabled={disabled}
        {...data}
      />
      <button type="submit" className="btn-s" disabled={disabled}>
        Conectar
      </button>
    </form>
  );
}
