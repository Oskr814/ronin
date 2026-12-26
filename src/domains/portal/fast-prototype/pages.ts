import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { prototypePatchPath } from '../requests.js';
import type { PortalRequest, Prototype } from '../types.js';

// A request's pages (#1467): one per round under its proto/, written over
// by each version.

export const pageFile = (round: number) => `${round}.html`;

export async function readPage(r: PortalRequest, p: Prototype | undefined): Promise<string | undefined> {
  return p?.html ? readFile(prototypePatchPath(r.number, p.html), 'utf8') : undefined;
}

// Whole or not at all: someone may be opening it.
export async function writePage(n: number, round: number, html: string): Promise<string> {
  const path = prototypePatchPath(n, pageFile(round));
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(`${path}.tmp`, html, { mode: 0o600 });
  await rename(`${path}.tmp`, path);

  return pageFile(round);
}

// What's for the team to decide, each point once: what a change before left
// open stays (it's what holds the request for a dev, autonomy.ts).
const MAX_POINTS = 10;
export function withPoints(p: Prototype | undefined, points: string[]): Prototype['team'] {
  const decide = [...new Set([...(p?.team?.decide ?? []), ...points])].slice(0, MAX_POINTS);

  return { changes: p?.team?.changes ?? [], tests: p?.team?.tests ?? [], decide, risks: p?.team?.risks ?? [] };
}
