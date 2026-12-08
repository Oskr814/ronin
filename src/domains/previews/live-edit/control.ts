import type { LiveSession } from './types.js';

// Asks the chat's process (proxy.ts's /__ronin/control) to send or discard
// the changes, or to close it, in the loopback the API and the runner share.
export async function toSession(
  session: LiveSession,
  action: 'finish' | 'discard' | 'close',
  body: Record<string, unknown> = {},
): Promise<{ ok: boolean; error?: string }> {
  if (!session.control) return { ok: false, error: 'la sesión no está abierta' };

  try {
    const res = await fetch(`http://127.0.0.1:${session.control.port}/__ronin/control/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ronin-Control': session.control.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    if (res.ok) return { ok: true };
    const out = (await res.json().catch(() => ({}))) as { error?: string };

    return { ok: false, error: out.error ?? 'la sesión no respondió' };
  } catch {
    return { ok: false, error: 'no se pudo hablar con el proceso de la sesión' };
  }
}
