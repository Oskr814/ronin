import { S, changed } from './store.js';

// ---------- the API
export class Unauthorized extends Error {}

// Why the session ended, in the server's words when it says more than that
// there's none (an account that changed its password).
async function sessionEnded(response: Response) {
  const body = (await response.json().catch(() => null)) as { error?: string; entry?: string } | null;
  if (body?.entry === 'link') S.entry = 'link';
  const why = body?.error;
  return why && why !== 'sin sesión' ? why : 'Tu sesión del tablero venció. Vuelve a entrar.';
}

// Personal mode's way in (#503): there's no button, just the command.
export const LINK_ENTRY = 'En la carpeta de ronin, corre scripts/local.sh open y abre el enlace que imprime. Vale 10 minutos y una sola vez.';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (response.status === 401) throw new Unauthorized(await sessionEnded(response));
  if (S.relogin && S.reloginOpened) {
    S.relogin = null;
    S.reloginOpened = false;
    changed();
  }
  if (!response.ok) {
    // The API's own explanation when it has one (an action it refused).
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    // The rest of it too, for whoever needs more than the words (a deploy's new plan, #158).
    throw Object.assign(new Error(body?.error ?? `${path}: ${response.status}`), { body });
  }
  return (response.status === 204 ? null : response.json()) as Promise<T>;
}

// The session ended. With something written on screen (a dialog open, a
// comment half done) the page stays: a notice on top logs in again in
// another tab, and what was written is still here to send again. Returns
// whether the page went to the login (otherwise the caller shows its error).
export function showLogin(error?: Error): boolean {
  const writing =
    document.querySelector('body > div > .scrim, body > .scrim') ||
    [...document.querySelectorAll<HTMLTextAreaElement>('#shell textarea')].some((area) => area.value.trim());
  if (error && writing) {
    S.relogin = error.message;
    // With a link there's no button to open: the next answer that goes well means the person is back.
    S.reloginOpened = S.entry === 'link';
    changed();
    return false;
  }
  S.login = { why: error && S.snap ? error.message : null };
  changed();
  return true;
}
