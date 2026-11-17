import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { countsOf, scanFile, scanTone, toneFiles } from '../test/tone/tone.js';

// The tone check (#611, AGENTS.md «El tono») from the command line.
//   pnpm tone                 what it finds, everywhere
//   pnpm tone <archivo>…      what it finds in those files
//   pnpm tone --update        rewrites test/tone/baseline.json with what's there now
const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);

if (args.includes('--update')) {
  const counts = countsOf(scanTone(root));
  writeFileSync(resolve(root, 'test/tone/baseline.json'), `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`test/tone/baseline.json: ${Object.values(counts).reduce((a, b) => a + b, 0)} en ${Object.keys(counts).length} archivos`);
} else {
  const files = args.length ? args.filter((f) => toneFiles(root).includes(f)) : toneFiles(root);
  const found = files.flatMap((f) => scanFile(root, f));
  for (const f of found) console.log(`${f.file}:${f.line}  ${f.kind}: ${f.word}`);
  console.log(`${found.length} en ${new Set(found.map((f) => f.file)).size} archivos`);
}
