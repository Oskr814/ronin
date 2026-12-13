import { beforeEach, describe, expect, it } from 'vitest';
import type { ExternalRef, IdentityRef } from '../contract/common.js';
import type { CodeIntegration } from '../contract/code.js';
import type { CodeHarness, CodeWorld } from './code.js';
import { describeChangeContent } from './code-content.js';
import { describeChangeReview } from './code-review.js';
import { describeCodeExtras } from './code-extras.js';
import { describeChangeMerge } from './code-merge.js';

// The battery of what the dashboard reads and writes of a change (#970):
// its files, its conversation and what's optional. It runs against the
// fake; GitHub's side is tested with its recorded answers
// (integrations/github/code/*.test.ts) and, when the dashboard moves to
// the contract, in the sandbox (#507).

export interface ChangeWorld extends CodeWorld {
  // A commit on the project's branch, and its sha: a new branch starts
  // from the base. `files` changes the tree (null takes a file away).
  push(branch: string, files?: Record<string, string | null>): Promise<string>;
  // An issue of the project; its number.
  issue(): Promise<number>;
  // The CI fails a check of the change's head, with what its job printed.
  failCheck(ref: ExternalRef, name: string, log: string): Promise<void>;
  // A run of the CI on a branch or a tag.
  addRun(refName: string, run: { name: string; state: 'success' | 'failure'; event: string; headSha: string }): Promise<void>;
  // A tag on the branch's head.
  tag(name: string, branch: string): Promise<void>;
  // Whose account merged the change; null while it isn't merged.
  mergedBy(ref: ExternalRef): Promise<IdentityRef | null>;
}

export interface ChangeHarness extends CodeHarness {
  world: ChangeWorld;
}

// What the parts of the battery share: the harness of the test that runs,
// and opening a change on a branch of its own.
export interface CodeContext {
  h: () => ChangeHarness;
  open: (opts?: { title?: string; body?: string; files?: Record<string, string | null> }) => Promise<{ ref: ExternalRef; branch: string; sha: string }>;
}

export function describeChangeContract(name: string, makeHarness: () => Promise<ChangeHarness>): void {
  describe(`contrato de código, lo del tablero: ${name}`, () => {
    let h: ChangeHarness;
    let code: CodeIntegration;
    let branches = 0;

    beforeEach(async () => {
      h = await makeHarness();
      code = h.integration;
    });

    const open: CodeContext['open'] = async (opts = {}) => {
      const branch = `contract/${++branches}`;
      const sha = await h.world.push(branch, opts.files);
      const ref = await code.openChange({ project: h.project, branch, base: h.base, title: opts.title ?? 'Un cambio', body: opts.body ?? 'Para probar' });

      return { ref, branch, sha };
    };

    const context: CodeContext = { h: () => h, open };
    describeChangeContent(context);
    describeChangeReview(context);
    describeCodeExtras(context);
    describeChangeMerge(context);

    it('dice si un cambio viene de un fork', async () => {
      const { ref } = await open();

      const change = await code.getChange(ref);

      expect(change.fromFork).toBe(false);
    });

    it('pone un estado en otro commit, y no es de los checks del head', async () => {
      const { ref, sha, branch } = await open();
      await h.world.push(branch);

      await code.setStatus(ref, { name: 'ronin/review', state: 'success', commitSha: sha });

      expect((await code.getChange(ref)).checks).toEqual([]);
    });
  });
}
