import { describe, expect, it, vi } from 'vitest';

// What ronin writes straight to GitHub carries the visible signature only
// in personal mode (#503), where the account is the dev's.
const config = vi.hoisted(() => ({ mode: 'team', githubLogin: 'ana' }));
vi.mock('../config/config.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../config/config.js')>()), config }));

const { signed } = await import('./github.js');

describe('signed', () => {
  it('leaves the text as it is with an account of its own', () => {
    config.mode = 'team';

    const text = signed('Listo.');

    expect(text).toBe('Listo.');
  });

  it('signs it as asked by the dev in personal mode', () => {
    config.mode = 'personal';

    const text = signed('Listo.');

    expect(text).toBe('Listo.\n\n---\n🤖 ronin, a pedido de @ana');
  });
});
