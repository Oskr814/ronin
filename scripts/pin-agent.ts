// Fixes the version of an agent's program that ronin installs (#1381):
// writes its packages' addresses, hashes and sizes in agents.json, as npm
// says them.
//   pnpm pin-agent claude 2.1.304
//   pnpm pin-agent codex 0.175.0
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

// Each architecture's package, as each agent publishes it, and its executable in it.
const PACKAGES: Record<string, (arch: Arch) => { id: string; bin: string }> = {
  claude: (arch) => ({ id: `@anthropic-ai/claude-code-linux-${arch}/${version}`, bin: 'claude' }),
  codex: (arch) => ({ id: `@openai/codex/${version}-linux-${arch}`, bin: `vendor/${arch === 'x64' ? 'x86_64' : 'aarch64'}-unknown-linux-musl/bin/codex` }),
};
type Arch = 'x64' | 'arm64';

async function buildOf(arch: Arch) {
  const { id, bin } = PACKAGES[kind]!(arch);

  const meta = await fetch(`https://registry.npmjs.org/${id}`);
  if (!meta.ok) throw new Error(`npm respondió ${meta.status} por ${id}`);
  const { dist } = (await meta.json()) as { dist: { tarball: string; integrity: string; unpackedSize: number } };
  if (!dist.integrity.startsWith('sha512-')) throw new Error(`npm no da un sha512 de ${dist.tarball}`);

  // Its size from a piece of it: a HEAD to npm doesn't always say it.
  const piece = await fetch(dist.tarball, { headers: { range: 'bytes=0-0', 'accept-encoding': 'identity' } });
  await piece.body?.cancel();
  const bytes = Number(piece.headers.get('content-range')?.split('/')[1]);
  if (!(bytes > 0)) throw new Error(`npm no dice cuánto pesa ${dist.tarball}`);

  return { url: dist.tarball, integrity: dist.integrity, bytes, unpackedBytes: dist.unpackedSize, bin };
}

pin.version = version;
pin.builds = { x64: await buildOf('x64'), arm64: await buildOf('arm64') };
writeFileSync(FILE, `${JSON.stringify(pins, null, 2)}\n`);
console.log(`${pin.package} queda en ${version}.`);
