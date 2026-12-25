import { useShell } from '@apps/dashboard/src/shell/hooks.js';

// A command to run on a machine, with its button to copy it. Over http the
// browser gives no clipboard: it's selected by hand.
export function Command({ code }: { code: string }) {
  const shell = useShell();
  const copy = () =>
    void navigator.clipboard?.writeText(code).then(
      () => shell.toast('Comando copiado.'),
      () => shell.toast('No se pudo copiar: selecciona el comando y cópialo a mano.'),
    );

  return (
    <div className="runner-cmd">
      <code>{code}</code>
      {navigator.clipboard ? (
        <button className="btn-s" onClick={copy}>
          Copiar
        </button>
      ) : null}
    </div>
  );
}
