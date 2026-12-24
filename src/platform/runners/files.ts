import { dirname, join, relative } from 'node:path';
import { host } from '../host/host.js';
import { inside, type RunFile } from './protocol.js';

// The files of a run's output directory, to and from another machine
// (#1340): only regular ones, never a link.

export class TooMuchError extends Error {}

export async function filesIn(dir: string, max: number): Promise<RunFile[]> {
  const found: RunFile[] = [];
  let total = 0;
  const walk = async (from: string): Promise<void> => {
    for (const entry of await host().fs.readdir(from, { withFileTypes: true })) {
      const path = join(from, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const data = await host().fs.readFile(path);
        total += data.length;
        if (total > max) throw new TooMuchError(`los archivos de la corrida pasan de ${Math.round(max / 1024 / 1024)} MB`);
        found.push({ path: relative(dir, path), data: data.toString('base64') });
      }
    }
  };
  await walk(dir);

  return found;
}

export async function writeFiles(dir: string, files: RunFile[]): Promise<void> {
  for (const { path, data } of files) {
    if (!inside(path)) throw new Error(`ruta inválida en los archivos de la corrida: ${path}`);

    const to = join(dir, path);
    await host().fs.mkdir(dirname(to), { recursive: true });
    // Never through what was there: a new file in its place.
    await host().fs.rm(to, { force: true });
    await host().fs.writeFile(to, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 });
  }
}
