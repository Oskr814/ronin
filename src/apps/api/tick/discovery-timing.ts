import { ms } from '@platform/timing-report.js';

// What each part of a tick's discovery took (#1049): reading the tracker
// (`ingest`), the works in progress (`inProgress`), ronin's open PRs
// (`openPrs`) and each flow's jobs (`issues`, `review`, `issueCommands`,
// `updates`, `exploration`). The flows run at once, so the parts can add up
// to more than `discoveryMs`.

// A discovery that took longer leaves a line saying where it went.
export const SLOW_DISCOVERY_MS = 20_000;

export async function timedPart<T>(parts: Record<string, number>, name: string, fn: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    parts[name] = Math.round(performance.now() - start);
  }
}

export function slowDiscovery(totalMs: number, parts: Record<string, number>, limitMs = SLOW_DISCOVERY_MS): string | null {
  if (totalMs <= limitMs) return null;

  const slowest = Object.entries(parts).sort(([, a], [, b]) => b - a)[0];
  if (!slowest) return `descubrimiento lento: ${ms(totalMs)}`;

  return `descubrimiento lento: ${ms(totalMs)}, lo más lento fue ${slowest[0]} (${ms(slowest[1])})`;
}
