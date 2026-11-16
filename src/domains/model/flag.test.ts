import { afterEach, describe, expect, it } from 'vitest';
import { importOn, reflectOn } from './flag.js';

const ENTRY = { productRepo: 'contoso/contoso', productRepoPath: '/tmp/contoso' };

afterEach(() => {
  delete process.env.RONIN_MODE;
});

// #501, plan B, B2a: the planner is the only path, so every repo is imported.
describe("the model's flags of a repo", () => {
  it('imports every repo, and reflects the labels only when its entry says so', () => {
    const flags = (entry: typeof ENTRY & { model?: Record<string, unknown> }) => [importOn(entry), reflectOn(entry)];

    expect([flags(ENTRY), flags({ ...ENTRY, model: { reflect: true } }), flags({ ...ENTRY, model: { write: false, decide: 'shadow' } })]).toEqual([
      [true, false],
      [true, true],
      [true, false],
    ]);
  });

  it('reflects in personal mode too (#503)', () => {
    process.env.RONIN_MODE = 'personal';

    expect(reflectOn(ENTRY)).toBe(true);
  });
});
