import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every test run gets its own temporary folder, and it goes away when the run
// ends. The tests make their scratch folders with tmpdir(), which follows
// TMPDIR, and most never delete them: without this, each `pnpm test` left
// some 2 GB in /tmp, and the folder emptied itself only on a reboot.
export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'ronin-vitest-'));
  process.env.TMPDIR = dir;

  return () => rmSync(dir, { recursive: true, force: true });
}
