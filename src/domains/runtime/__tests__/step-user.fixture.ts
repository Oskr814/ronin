// First: the configuration the rest loads needs it.
import '../../../../test/setup-env.js';
import { chmod, chown, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localHost } from '@platform/host/host.js';
import { stepProcess } from '@domains/runtime/app/steps.js';

// Run as root by step-user.test.ts: an app's step with variables, in a
// checkout laid out as ronin's (agent-user.ts, agent-clones.ts), with real
// users and permissions. Prints what happened, as JSON.

const user = { name: 'agent-test', uid: 61_001, gid: 61_002, home: '/' };
// Not tmpdir(): the tests' own (test/global-tmp.ts) is closed to other users.
const root = await mkdtemp('/tmp/ronin-step-user-');
const repo = join(root, 'repo');
const checkout = join(repo, 'ronin-worktrees', 'preview');
const logFile = join(root, 'app.log');

await chmod(root, 0o755);
await mkdir(checkout, { recursive: true });
await writeFile(join(checkout, 'app.sh'), 'echo "arranca: $TOKEN $(id -u) $(id -g) $(id -G)"\nwhile :; do sleep 1; done\n');
await chown(repo, 0, user.gid);
await chmod(repo, 0o750);
await chown(checkout, user.uid, user.gid);
await chmod(checkout, 0o705);

// What an agent of the checkout reads of a process's environment.
const agentReads = (pid: number) =>
  localHost.exec('cat', [`/proc/${pid}/environ`], { uid: user.uid, gid: user.gid }).then(
    ({ stdout }) => stdout,
    (error: { stderr: string }) => error.stderr,
  );

async function start(vars?: Record<string, string>) {
  await writeFile(logFile, '');
  // The manifest's own variables, as the step has them: root must not run with them.
  const extra = { LD_PRELOAD: '/no-existe.so', PATH: '/usr/bin:/bin', TOKEN: "un 'valor'\ncon $HOME", ...vars };
  const pid = localHost.startLogged(`exec sh ${join(checkout, 'app.sh')}`, { cwd: checkout, logFile, ...stepProcess({ as: user }, extra, vars) });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const result = {
    alive: localHost.alive(pid),
    log: await readFile(logFile, 'utf8'),
    read: await agentReads(pid),
  };
  await localHost.stopGroup(pid);

  return result;
}

try {
  console.log(JSON.stringify({ plain: await start(), apart: await start({ OTRA: 'x' }) }));
} finally {
  await rm(root, { recursive: true, force: true });
}
