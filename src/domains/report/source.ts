import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { isVersion } from '@platform/version/releases.js';
import { RONIN_REPO } from './template.js';

// ronin's own code, which the image doesn't bring: a copy of the public
// repository at the version installed, kept in ronin's data so that a report
// doesn't wait for it. Read here, by ronin: the agent only gets the text of
// the files it asks for.

const DAY = 24 * 60 * 60_000;
const MAX_FILE = 20_000;

const root = () => config.reportSourceDir;

// Without a published version, main's of today, which may not be the same code.
async function fresh(dir: string, version: string | null): Promise<boolean> {
  const at = await stat(dir).catch(() => null);

  return Boolean(at) && (version !== null || Date.now() - at!.mtimeMs < DAY);
}

// Where the code is, downloaded if it isn't there. The copies of other versions go.
export async function readySource(): Promise<string> {
  const version = config.version && isVersion(config.version) ? config.version : null;
  // Installed by hand, it runs from its own checkout.
  if (!version && existsSync(resolve('src/apps/api/routes.ts'))) return resolve('.');

  const ref = version ?? 'main';
  const dir = join(root(), ref);
  if (await fresh(dir, version)) return dir;

  await mkdir(root(), { recursive: true });
  const making = join(root(), `.${ref}-${process.pid}-${Date.now()}`);
  try {
    // Without credentials: it's public, and none of the installation's has to do with it.
    await host().exec(
      'git',
      ['-c', 'credential.helper=', 'clone', '--quiet', '--depth', '1', '--branch', ref, `https://github.com/${RONIN_REPO}.git`, making],
      {
        timeout: 60_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
    );
    await rm(dir, { recursive: true, force: true });
    // Another report may have just put it there.
    await rename(making, dir).catch(async (error: unknown) => {
      if (!(await fresh(dir, version))) throw error;
    });
  } finally {
    await rm(making, { recursive: true, force: true });
  }
  for (const name of await readdir(root())) if (name !== ref && !name.startsWith('.')) await rm(join(root(), name), { recursive: true, force: true });

  return dir;
}

const CODE = /\.tsx?$/;
const LEFT_OUT = /(\.test\.tsx?|\.fixture\.ts)$/;
const LEFT_OUT_DIRS = new Set(['__tests__', 'vendor', 'node_modules', 'migrations', 'simulator', 'contract-tests']);

// Its files of code, by their path from the root of the repository.
export async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory() && !LEFT_OUT_DIRS.has(entry.name)) await walk(path);
      else if (entry.isFile() && CODE.test(entry.name) && !LEFT_OUT.test(entry.name)) out.push(relative(dir, path).split(sep).join('/'));
    }
  };
  await walk(join(dir, 'src'));

  return out.sort();
}

// What the person quotes, as the page said it.
export const quoted = (text: string): string[] => [...text.matchAll(/[«"“]([^»"”\n]{4,120})[»"”]/g)].map((m) => m[1]!.trim());

// The files where the words the person quotes are written.
export async function filesSaying(dir: string, files: string[], phrases: string[], max = 12): Promise<string[]> {
  if (!phrases.length) return [];

  const wanted = phrases.map((p) => p.toLowerCase());
  const found = await Promise.all(
    files.map(async (file) => {
      const text = (await readFile(join(dir, file), 'utf8')).toLowerCase();

      return wanted.some((p) => text.includes(p)) ? file : null;
    }),
  );

  return found.filter((f): f is string => f !== null).slice(0, max);
}

// The index, a folder a line: shorter than every path whole.
export function indexOf(files: string[]): string {
  const folders = new Map<string, string[]>();
  for (const file of files) {
    const cut = file.lastIndexOf('/');
    const folder = file.slice(0, cut);
    folders.set(folder, [...(folders.get(folder) ?? []), file.slice(cut + 1)]);
  }

  return [...folders].map(([folder, names]) => `${folder}/: ${names.join(' ')}`).join('\n');
}

// Only files of the index: a path the agent makes up isn't read.
export async function readFiles(dir: string, files: string[], asked: string[], max: number): Promise<Array<{ path: string; text: string }>> {
  const known = new Set(files);
  const paths = [...new Set(asked)].filter((p) => known.has(p)).slice(0, max);

  return Promise.all(paths.map(async (path) => ({ path, text: (await readFile(join(dir, path), 'utf8')).slice(0, MAX_FILE) })));
}
