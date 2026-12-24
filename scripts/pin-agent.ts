// Fixes the version of an agent's program that ronin installs (#1381):
// writes its packages' addresses, hashes and sizes in agents.json, as npm
// says them.
//   pnpm pin-agent claude 2.1.304
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = join(import.meta.dirname, '..', 'agents.json');
const [kind = '', version = ''] = process.argv.slice(2);
const pins = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, { package: string; version: string; builds: Record<string, object> }>;
const pin = pins[kind];
if (!pin || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Uso: pnpm pin-agent <${Object.keys(pins).join('|')}> <versión>`);
  process.exit(2);
}

async function buildOf(arch: string) {
  const meta = await fetch(`https://registry.npmjs.org/${pin.package}-linux-${arch}/${version}`);
  if (!meta.ok) throw new Error(`npm respondió ${meta.status} por ${pin.package}-linux-${arch}@${version}`);
  const { dist } = (await meta.json()) as { dist: { tarball: string; integrity: string; unpackedSize: number } };
  if (!dist.integrity.startsWith('sha512-')) throw new Error(`npm no da un sha512 de ${dist.tarball}`);

  const head = await fetch(dist.tarball, { method: 'HEAD', headers: { 'accept-encoding': 'identity' } });

  return { url: dist.tarball, integrity: dist.integrity, bytes: Number(head.headers.get('content-length')), unpackedBytes: dist.unpackedSize };
}

pin.version = version;
pin.builds = { x64: await buildOf('x64'), arm64: await buildOf('arm64') };
writeFileSync(FILE, `${JSON.stringify(pins, null, 2)}\n`);
console.log(`${pin.package} queda en ${version}.`);
