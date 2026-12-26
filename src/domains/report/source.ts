import { readdir, readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '@platform/config/config.js';
import { isVersion } from '@platform/version/releases.js';
import { RONIN_REPO } from './template.js';

// ronin's own code, which the image doesn't bring, read from its public
// repository at the version installed: the list of its files in one
// request, and then only the few the agent asks for. Nothing is downloaded
// whole nor kept, and the agent only gets the text of those files.

const MAX_FILE = 20_000;
const TIMEOUT_MS = 10_000;

// Without a published version, main's, which may not be the same code.
export const sourceRef = (): string => (config.version && isVersion(config.version) ? config.version : 'main');

// Without credentials: it's public, and none of the installation's has to do with it.
async function read(url: string, fetcher: typeof fetch): Promise<Response> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GitHub respondió ${res.status} al leer el código`);

  return res;
}

const CODE = /^src\/.+\.tsx?$/;
const LEFT_OUT = /(\.test\.tsx?|\.fixture\.ts)$|\/(__tests__|vendor|migrations|simulator|contract-tests)\//;

// Its files of code, by their path from the root of the repository.
export async function sourceFiles(ref: string, fetcher: typeof fetch = fetch): Promise<string[]> {
  const res = await read(`https://api.github.com/repos/${RONIN_REPO}/git/trees/${ref}?recursive=1`, fetcher);
  const { tree } = (await res.json()) as { tree: Array<{ path: string; type: string }> };

  return tree.filter((e) => e.type === 'blob' && CODE.test(e.path) && !LEFT_OUT.test(e.path)).map((e) => e.path);
}

// Only files of the index: a path the agent makes up isn't asked for. One that can't be read is left out.
export async function readFiles(
  ref: string,
  files: string[],
  asked: string[],
  max: number,
  fetcher: typeof fetch = fetch,
): Promise<Array<{ path: string; text: string }>> {
  const known = new Set(files);
  const paths = [...new Set(asked)].filter((p) => known.has(p)).slice(0, max);
  const got = await Promise.all(
    paths.map(async (path) => {
      const text = await read(`https://raw.githubusercontent.com/${RONIN_REPO}/${ref}/${path}`, fetcher).then(
        (res) => res.text(),
        () => null,
      );

      return text === null ? null : { path, text: text.slice(0, MAX_FILE) };
    }),
  );
  const out = got.filter((f) => f !== null);
  if (paths.length && !out.length) throw new Error('no se pudo leer ningún archivo del código en GitHub');

  return out;
}

// What the person quotes, as the page said it.
export const quoted = (text: string): string[] => [...text.matchAll(/[«"“]([^»"”\n]{4,120})[»"”]/g)].map((m) => m[1]!.trim());

// The code that runs here: src/ in development, what it's compiled to in dist/ otherwise.
const RUNNING = fileURLToPath(new URL('../../', import.meta.url));

// The files of the index where the words the person quotes are written,
// looked up in the code that runs, which has the same paths. The pages of
// the dashboard are compiled together: those are found by the index.
export async function filesSaying(files: string[], phrases: string[], max = 12, root = RUNNING): Promise<string[]> {
  if (!phrases.length) return [];

  const wanted = phrases.map((p) => p.toLowerCase());
  const indexed = new Map(files.map((f) => [f.replace(/\.tsx?$/, ''), f]));
  const names = await readdir(root, { recursive: true });
  const found = await Promise.all(
    names.map(async (name) => {
      const file = /\.(js|tsx?)$/.test(name)
        ? indexed.get(
            `src/${name
              .split(sep)
              .join('/')
              .replace(/\.(js|tsx?)$/, '')}`,
          )
        : undefined;
      if (!file) return null;
      const text = (await readFile(join(root, name), 'utf8')).toLowerCase();

      return wanted.some((p) => text.includes(p)) ? file : null;
    }),
  );

  return found.filter((f) => f !== null).slice(0, max);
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
