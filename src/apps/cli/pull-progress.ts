import { createInterface } from 'node:readline';
import { amount, hear, isManifest, layersOf, leaveOut, type Manifest, type PullEvent } from '@platform/version/pull-progress.js';

// Counts an image's bytes while Docker downloads it, for scripts/updates.sh
// (#1357), which has no more than bash:
//   { docker manifest inspect -v <imagen>; docker manifest inspect -v <la instalada>; <POST /images/create> } \
//     | node dist/apps/cli/pull-progress.js <arquitectura>
// The first line is the manifest, the second the installed version's, if it
// could be read, and the rest, Docker's events. Prints «bytes total» every half
// second at most, once something came: before, the total may still go down.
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

  const event = JSON.parse(line) as PullEvent | Manifest | Manifest[];
  if (isManifest(event)) {
    leaveOut(layers, layersOf(event, arch));
    continue;
  }

  if (event.error) {
    console.error(event.error);
    process.exitCode = 1;
  }
  hear(layers, event);
  if (Date.now() - said < EVERY_MS) continue;

  const { bytes, total } = amount(layers);
  if (!bytes) continue;

  said = Date.now();
  console.log(`${bytes} ${total}`);
}
