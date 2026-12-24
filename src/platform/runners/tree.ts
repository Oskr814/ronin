import { join } from 'node:path';
import type { AgentUser } from '../agents/own-user.js';
import { asAgent } from '../agents/own-user.js';
import { host } from '../host/host.js';
import { MAX_FILES_BYTES, type RunTree } from './protocol.js';

// A run's checkout, taken from the machine it works on to the central node's
// (#1340): what ronin checks and publishes is there, as if the agent had
// worked in it. As a stash: a commit of the working tree whose parents are
// HEAD and the index. What git ignores stays where it is.

const REF = 'refs/ronin/tree';
const MAX_BUNDLE = Math.ceil((MAX_FILES_BYTES * 4) / 3);

// All as the agent's user, who can write in its .git: nothing here is read
// or written by root. Prints HEAD, its branch and the bundle, a line each.
const PACK = `set -e
dir=$(git rev-parse --absolute-git-dir)
as='-c user.name=ronin -c user.email=ronin@localhost'
head=$(git rev-parse HEAD)
staged=$(git write-tree 2>/dev/null || git rev-parse 'HEAD^{tree}')
index=$(git $as commit-tree -m index -p "$head" "$staged")
rm -f "$dir/ronin-index" "$dir/ronin.bundle"
cp "$dir/index" "$dir/ronin-index" 2>/dev/null || :
export GIT_INDEX_FILE="$dir/ronin-index"
git add -A --ignore-errors >/dev/null 2>&1 || :
tree=$(git $as commit-tree -m tree -p "$head" -p "$index" "$(git write-tree)")
unset GIT_INDEX_FILE
git update-ref ${REF} "$tree"
git bundle create --quiet "$dir/ronin.bundle" ${REF} "^$1"
echo "$head"
git symbolic-ref --short -q HEAD || echo
base64 -w0 "$dir/ronin.bundle"
rm -f "$dir/ronin-index" "$dir/ronin.bundle"`;

const own = (dir: string, user: AgentUser | null, more: object = {}) => (user ? asAgent(user, { cwd: dir, ...more }) : { cwd: dir, ...more });

export async function packTree(dir: string, start: string, user: AgentUser | null): Promise<RunTree> {
  const { stdout } = await host().exec('sh', ['-c', PACK, 'sh', start], own(dir, user, { maxBuffer: 256 * 1024 * 1024 }));
  const [head, branch, bundle] = stdout.split('\n');
  if (bundle.length > MAX_BUNDLE) throw new Error(`los cambios de la corrida pasan de ${MAX_FILES_BYTES / 1024 / 1024} MB`);

  return { head, branch: branch || null, bundle };
}

// `dir` has the commit the run started from, and nobody works in it.
export async function applyTree(dir: string, tree: RunTree, user: AgentUser | null): Promise<void> {
  const git = async (...args: string[]) => (await host().exec('git', args, own(dir, user))).stdout.trim();
  if (tree.branch !== null) await git('check-ref-format', '--branch', tree.branch);

  const temp = await host().fs.mkdtemp('ronin-tree-');
  try {
    const file = join(temp, 'bundle');
    await host().fs.writeFile(file, Buffer.from(tree.bundle, 'base64'));
    if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, temp]);
    await git('fetch', '--quiet', '--no-tags', file, `+${REF}:${REF}`);
  } finally {
    await host().fs.rm(temp, { recursive: true, force: true });
  }
  if ((await git('rev-parse', `${REF}^1`)) !== tree.head) throw new Error('el estado del clon que envió el runner no corresponde a su commit');

  await clean(git);
  await git('checkout', '--quiet', '--force', ...(tree.branch === null ? ['--detach'] : ['-B', tree.branch]), REF);
  await git('reset', '--quiet', '--soft', tree.head);
  await git('read-tree', `${REF}^2`);
  await git('update-ref', '-d', REF);
}

// Back to where the run started, to do it again here.
export async function restoreTree(dir: string, start: string, branch: string, user: AgentUser | null): Promise<void> {
  const git = async (...args: string[]) => (await host().exec('git', args, own(dir, user))).stdout.trim();

  await clean(git);
  await git('checkout', '--quiet', '--force', '-B', branch, start);
}

async function clean(git: (...args: string[]) => Promise<string>): Promise<void> {
  await git('reset', '--quiet', '--hard');
  await git('clean', '--quiet', '-fd');
}
