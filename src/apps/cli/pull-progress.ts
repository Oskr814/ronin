import { createInterface } from 'node:readline';
import { amount, hear, layersOf, type PullEvent } from '@platform/version/pull-progress.js';

// Counts an image's bytes while Docker downloads it, for scripts/updates.sh
// (#1357), which has no more than bash:
//   { docker manifest inspect -v <imagen>; <POST /images/create> } | node dist/apps/cli/pull-progress.js <arquitectura>
// The first line is the manifest and the rest, Docker's events. Prints
// «bytes total» every half second at most.
const EVERY_MS = 500;

const arch = process.argv[2] ?? 'amd64';
let layers: ReturnType<typeof layersOf> | null = null;
let said = 0;

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  if (!layers) {
    layers = layersOf(JSON.parse(line), arch);
    continue;
  }

  const event = JSON.parse(line) as PullEvent;
  if (event.error) {
    console.error(event.error);
    process.exitCode = 1;
  }
  hear(layers, event);
  if (Date.now() - said < EVERY_MS) continue;

  said = Date.now();
  const { bytes, total } = amount(layers);
  if (total) console.log(`${bytes} ${total}`);
}
