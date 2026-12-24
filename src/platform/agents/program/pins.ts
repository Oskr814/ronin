import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The agents' programs (#1381): Claude Code and Codex aren't in ronin's image, they're
// downloaded from npm by each installation that uses them. Each version of
// ronin fixes which one, with its hash, in agents.json; scripts/pin-agent.ts
// writes it. The image's `claude` and `codex` (docker/agent-program.sh) run the one
// of its agents.json, so ronin and a terminal use the same.

export interface Build {
  url: string;
  // As npm says it: `sha512-<base64>`.
  integrity: string;
  bytes: number;
  unpackedBytes: number;
  // Its executable, in the package: Codex's is in a folder of its architecture.
  bin: string;
}

export interface Pin {
  // As people know it.
  name: string;
  package: string;
  version: string;
  build: Build;
}

// Where a program goes: one folder per version, root's.
export interface Place {
  dir: string;
  // Those an image of one's own brings (Dockerfile's AGENTS), for a machine without internet.
  bundled: string;
  pin: Pin;
}

const PINS_FILE = join(import.meta.dirname, '../../../../agents.json');

type PinsFile = Record<string, Omit<Pin, 'build'> & { builds: Record<string, Build> }>;

let pins: PinsFile | null = null;

// The program of an agent, where ronin installs them (RONIN_AGENTS_DIR, the
// image's). Null when it doesn't: a ronin installed by hand and the demo
// use the command they have.
export function placeOf(kind: string, env = process.env): Place | null {
  const root = env.RONIN_AGENTS_DIR;
  if (!root) return null;

  const command = env[`${kind.toUpperCase()}_COMMAND`];
  if (command && command !== kind) return null;

  pins ??= JSON.parse(readFileSync(PINS_FILE, 'utf8')) as PinsFile;
  const found = pins[kind];
  const build = found?.builds[process.arch];
  if (!build) return null;

  const { builds: _, ...pin } = found;

  return { dir: join(root, kind), bundled: join('/usr/local/lib/ronin-agents', kind), pin: { ...pin, build } };
}

export const programKinds = (): string[] => ['claude', 'codex'];

export const isInstalled = ({ dir, bundled, pin }: Place): boolean => [dir, bundled].some((at) => existsSync(join(at, pin.version, pin.build.bin)));

export const npmPage = (pin: Pin) => `https://www.npmjs.com/package/${pin.package}/v/${pin.version}`;
