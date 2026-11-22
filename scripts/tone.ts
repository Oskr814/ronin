import { writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { countsOf, scanFile, scanTone, toneFiles } from '../test/tone/tone.js';

// The tone check (#611, AGENTS.md «El tono») from the command line.
//   pnpm tone                 what it finds, everywhere
//   pnpm tone <archivo|carpeta>…  what it finds there
//   pnpm tone --update        rewrites test/tone/baseline.json with what's there now
const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);

if (args.includes('--update')) {
  const counts = countsOf(scanTone(root));
  writeFileSync(resolve(root, 'test/tone/baseline.json'), `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`test/tone/baseline.json: ${Object.values(counts).reduce((a, b) => a + b, 0)} en ${Object.keys(counts).length} archivos`);
} else {
  // Files or folders, from here or from the root.
  const asked = args.map((f) => relative(root, resolve(process.cwd(), f)));
  const all = toneFiles(root);
  const files = asked.length ? all.filter((f) => asked.some((a) => f === a || f.startsWith(`${a}/`))) : all;
  const found = files.flatMap((f) => scanFile(root, f));
  for (const f of found) console.log(`${f.file}:${f.line}  ${f.kind}: ${f.word}`);
  console.log(`${found.length} en ${new Set(found.map((f) => f.file)).size} archivos`);
}
