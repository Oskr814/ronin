import { cp, readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';

// The fixed cases (#1341): evals/repo is the toy repository every case
// starts from, and evals/cases/<name> has its issue, what's expected of it,
// the tests the agent never sees (check/) and a solution that passes them,
// which only proves that the case can be solved.

export const EVALS_DIR = resolve('evals');

const caseFile = z.object({
  expects: z.enum(['done', 'needs-info']),
  about: z.string().min(1),
  // Where its change may go, by how the path starts.
  allowed: z.array(z.string()).default([]),
});

export interface EvalCase extends z.infer<typeof caseFile> {
  name: string;
  dir: string;
  title: string;
  body: string;
}

export function parseIssue(text: string): { title: string; body: string } {
  const match = /^# (.+)\n+([\s\S]+)$/.exec(text);
  if (!match) throw new Error('el issue empieza con «# título» y sigue con su descripción');

  return { title: match[1]!.trim(), body: match[2]!.trim() };
}

export async function loadCases(only: string[] = [], root = EVALS_DIR): Promise<EvalCase[]> {
  const base = join(root, 'cases');
  const names = (await readdir(base, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const unknown = only.filter((name) => !names.includes(name));
  if (unknown.length) throw new Error(`No existe el caso ${unknown.join(', ')}. Los que hay: ${names.join(', ')}`);

  return Promise.all(
    names
      .filter((name) => !only.length || only.includes(name))
      .map(async (name) => {
        const dir = join(base, name);
        const settings = caseFile.parse(JSON.parse(await readFile(join(dir, 'case.json'), 'utf8')));

        return { name, dir, ...settings, ...parseIssue(await readFile(join(dir, 'issue.md'), 'utf8')) };
      }),
  );
}

// The toy repository, copied where a run works.
export const copyRepo = (to: string, root = EVALS_DIR) => cp(join(root, 'repo'), to, { recursive: true });

// A case's hidden tests, next to the code they import (../src/…).
export const CHECK_DIR = 'eval-check';

export async function copyChecks(evalCase: EvalCase, to: string): Promise<void> {
  const from = join(evalCase.dir, 'check');
  if (existsSync(from)) await cp(from, join(to, CHECK_DIR), { recursive: true });
}
