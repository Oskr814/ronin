// How long an agent told to stop has before it's killed.
const GRACE_MS = 5_000;

// Stops an agent's process when its run is cancelled (#1192): asked first,
// killed if it doesn't go. Returns what leaves it alone, for when it ended.
export function stopOnAbort(child: { kill(signal: NodeJS.Signals): unknown }, signal: AbortSignal | undefined, graceMs = GRACE_MS): () => void {
  if (!signal) return () => {};

  let killer: NodeJS.Timeout | undefined;
  const stop = () => {
    child.kill('SIGTERM');
    killer = setTimeout(() => child.kill('SIGKILL'), graceMs);
  };
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });

  return () => {
    signal.removeEventListener('abort', stop);
    clearTimeout(killer);
  };
}
