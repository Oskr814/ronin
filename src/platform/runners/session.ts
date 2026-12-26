import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { asAgent, type AgentUser } from '../agents/own-user.js';
import { host } from '../host/host.js';
import { CHECKOUT_MARK, MAX_SESSION_BYTES } from './protocol.js';

// An agent's session, from the machine it was made on to another (#1340),
// so a run goes on from the one before wherever each of them ran. Claude
// keeps it as a line of JSON per message, under projects/<the folder it ran
// in>/: here that folder is a mark, and each side puts its own.
//
// Its directory is the agent's: it's read and written as its user, never as root.

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// Longer, and Claude names the folder in another way.
const MAX_FOLDER = 200;
const MAX_TEXT = 128 * 1024 * 1024;

const zip = promisify(gzip);
const unzip = promisify(gunzip);
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

// What the agent thought is signed: with another path in it, it's refused.
function replaced(value: unknown, from: string, to: string): unknown {
  if (typeof value === 'string') return value.replaceAll(from, to);
  if (Array.isArray(value)) return value.map((item) => replaced(item, from, to));
  if (value === null || typeof value !== 'object') return value;
  if ('type' in value && (value.type === 'thinking' || value.type === 'redacted_thinking')) return value;

  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaced(item, from, to)]));
}

export function movedSession(text: string, from: string, to: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.includes(from)) return line;
      try {
        return JSON.stringify(replaced(JSON.parse(line), from, to));
      } catch {
        // Cut halfway by a run that was stopped: as it is.
        return line;
      }
    })
    .join('\n');
}

const own = (user: AgentUser | null, more: object = {}) => (user ? asAgent(user, { cwd: '/', ...more }) : { cwd: '/', ...more });

// Null when it isn't there, or is too big to travel.
export async function packSession(config: string, cwd: string, id: string, user: AgentUser | null): Promise<string | null> {
  if (!ID.test(id)) return null;

  const file = join(config, 'projects', folderOf(cwd), `${id}.jsonl`);
  const text = await host()
    .exec('cat', ['--', file], own(user, { maxBuffer: MAX_TEXT }))
    .then(
      ({ stdout }) => stdout,
      () => null,
    );
  if (!text) return null;

  const data = await zip(movedSession(text, cwd, CHECKOUT_MARK));

  return data.length > MAX_SESSION_BYTES ? null : data.toString('base64');
}

// False when Claude wouldn't find it there. `config` is the user's already.
export async function unpackSession(config: string, cwd: string, id: string, data: string, user: AgentUser | null): Promise<boolean> {
  const folder = folderOf(cwd);
  if (!ID.test(id) || folder.length > MAX_FOLDER) return false;

  const text = (await unzip(Buffer.from(data, 'base64'), { maxOutputLength: MAX_TEXT })).toString();
  const temp = await host().fs.mkdtemp('ronin-session-');
  try {
    const file = join(temp, 'session');
    await host().fs.writeFile(file, movedSession(text, CHECKOUT_MARK, cwd), { mode: 0o600 });
    if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, temp]);
    const to = join(config, 'projects', folder);
    await host().exec('mkdir', ['-p', '--', to], own(user));
    const kept = join(to, `${id}.jsonl`);
    // Gone first, so cp never writes through a link (GNU's --remove-destination, which macOS doesn't have).
    await host().exec('rm', ['-f', '--', kept], own(user));
    await host().exec('cp', ['--', file, kept], own(user));
  } finally {
    await host().fs.rm(temp, { recursive: true, force: true });
  }

  return true;
}
