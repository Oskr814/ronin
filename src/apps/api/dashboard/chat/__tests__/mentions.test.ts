import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCode } from '@platform/integrations/fakes/code.js';

// Whom a text that goes out from the chat mentions and won't hear of it (#1198).

const REPO = 'northwind/shoppingcart';
const at = vi.hoisted(() => ({ code: null as unknown as FakeCode }));
const log = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }));
vi.mock('@platform/logger.js', () => ({ log }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => ({ code: at.code, project: { repo: 'northwind/shoppingcart' } }) }));

const { unreachedBy } = await import('../actions/mentions.js');

beforeEach(() => {
  vi.clearAllMocks();
  at.code = new FakeCode();
  at.code.world.outsider('persona-de-fuera');
});

describe('unreachedBy', () => {
  it('says each one without access, once, and nothing of the rest', async () => {
    const warnings = await unreachedBy(REPO, '@ana-qa y @persona-de-fuera, ¿lo ven? @persona-de-fuera');

    expect(warnings).toEqual([`@persona-de-fuera no tiene acceso a ${REPO}: la mención no le llega.`]);
  });

  it("doesn't ask for a text that mentions nobody", async () => {
    const asked = vi.spyOn(at.code.world, 'outsidersOf');

    const warnings = await unreachedBy(REPO, 'Escribe a persona@gmail.com, o mira `@persona-de-fuera`');

    expect(warnings).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('says nothing when it could not be read: the text goes out all the same', async () => {
    vi.spyOn(at.code.world, 'outsidersOf').mockImplementation(() => {
      throw new Error('sin permiso');
    });

    const warnings = await unreachedBy(REPO, 'Hola @ana-qa');

    expect(warnings).toEqual([]);
    expect(log.error).toHaveBeenCalledOnce();
  });
});
