import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { host } from '@platform/host/host.js';

// Where an agent's session from an earlier run is (#841): the directory a
// conversation keeps for it, when the run went as an agent's user, or the
// account's own config, when it went as ronin's (a runner installed by
// hand). The agent keeps each one under projects/<the folder it ran in>/.
export async function sessionKept(id: string, dirs: { kept: string; account: string }): Promise<boolean> {
  for (const dir of [dirs.kept, dirs.account || join(homedir(), '.claude')]) {
    const projects = join(dir, 'projects');
    const folders = await readdir(projects).catch(() => [] as string[]);
    for (const folder of folders) if (await host().fs.exists(join(projects, folder, `${id}.jsonl`))) return true;
  }

  return false;
}
