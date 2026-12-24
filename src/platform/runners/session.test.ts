import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { movedSession, packSession, unpackSession } from './session.js';

const ID = '0b6f1a52-6d0f-4a53-9a53-0d5b0d3e6a11';
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ronin-session-test-'));
});
afterEach(async () => rm(root, { recursive: true, force: true }));

describe("an agent's session on its way to another machine", () => {
  it('is found there under the folder the run works in', async () => {
    const [here, there] = [join(root, 'aquí'), join(root, 'allá')];
    const folder = join(here, 'projects', '-work-taller-uno');
    await mkdir(folder, { recursive: true });
    await mkdir(there);
    await writeFile(join(folder, `${ID}.jsonl`), '{"cwd":"/work/taller.uno","n":1}\n');

    const data = await packSession(here, '/work/taller.uno', ID, null);
    const placed = await unpackSession(there, '/home/agent-1/repo', ID, data!, null);

    expect(placed).toBe(true);
    expect(await readFile(join(there, 'projects', '-home-agent-1-repo', `${ID}.jsonl`), 'utf8')).toBe('{"cwd":"/home/agent-1/repo","n":1}\n');
  });

  it('keeps what the agent thought as it signed it, and a line cut halfway', () => {
    const thinking = { type: 'thinking', thinking: 'miro /a/b.ts', signature: 'x' };
    const text = `${JSON.stringify({ content: [thinking, { type: 'text', text: 'en /a/b.ts' }] })}\n{"cwd":"/a`;

    const moved = movedSession(text, '/a', '/z');

    expect(moved).toBe(`${JSON.stringify({ content: [thinking, { type: 'text', text: 'en /z/b.ts' }] })}\n{"cwd":"/a`);
  });

  it('does not travel when it is not there, and is not written through a link', async () => {
    const outside = join(root, 'fuera');
    await writeFile(outside, 'intacto');
    const folder = join(root, 'projects', '-r');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `${ID}.jsonl`), '{}\n');
    const data = await packSession(root, '/r', ID, null);
    await rm(join(folder, `${ID}.jsonl`));
    await symlink(outside, join(folder, `${ID}.jsonl`));

    await unpackSession(root, '/r', ID, data!, null);

    expect(await readFile(outside, 'utf8')).toBe('intacto');
    expect(await packSession(root, '/otra', ID, null)).toBeNull();
    expect(await packSession(root, '/r', '../../x', null)).toBeNull();
  });
});
