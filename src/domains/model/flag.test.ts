import { afterEach, describe, expect, it } from 'vitest';
import { decideOn, importOn, reflectOn, shadowOn, writeOn } from './flag.js';

const ENTRY = { productRepo: 'contoso/contoso', productRepoPath: '/tmp/contoso' };
const flags = (entry: typeof ENTRY & { model?: Record<string, unknown> }) => [
  importOn(entry),
  writeOn(entry),
  shadowOn(entry),
  decideOn(entry),
  reflectOn(entry),
];

afterEach(() => {
  delete process.env.RONIN_MODE;
});

describe("the model's flags of a repo", () => {
  it('are off unless its entry turns them on', () => {
    const off = flags(ENTRY);
    const on = flags({ ...ENTRY, model: { import: true, write: true, decide: true, reflect: true } });

    expect(off).toEqual([false, false, false, false, false]);
    expect(on).toEqual([true, true, false, true, true]);
  });

  it('are all on in personal mode, without the shadow (#503)', () => {
    process.env.RONIN_MODE = 'personal';

    const personal = flags({ ...ENTRY, model: { decide: 'shadow' } });

    expect(personal).toEqual([true, true, false, true, true]);
  });
});
