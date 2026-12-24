import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';

// The title and the description of an issue or a pull request, asked from
// the chat (#1198), written as the person on the integrations' fakes.

const REPO = 'northwind/shoppingcart';
const PERSON = { id: 'u-persona', login: 'persona' };
const at = vi.hoisted(() => ({
  code: null as unknown as FakeCode,
  issues: null as unknown as FakeIssues,
  pr: null as unknown as ExternalRef,
  issue: null as unknown as ExternalRef,
  offered: [] as string[],
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({ code: at.code, project: { repo: 'northwind/shoppingcart' }, change: () => at.pr }),
  personIdentity: async () => PERSON,
}));
vi.mock('@platform/integrations/registry/numbered-issues.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/integrations/registry/numbered-issues.js')>()),
  numberedIssues: async () => ({ issues: at.issues, connectionId: 'c', project: { repo: 'northwind/shoppingcart' }, ref: () => at.issue }),
}));
vi.mock('../service/context.js', () => ({
  itemContext: async () => ({ entry: { productRepo: 'northwind/shoppingcart' }, detail: { pr: { number: 27 }, issue: { number: 12 } } }),
}));
vi.mock('../service/detail.js', () => ({
  offeredTo: async () => ({ actions: at.offered.map((id) => ({ id })), why: () => 'El pull request ya no está abierto.' }),
  mustOffer: async () => undefined,
}));
const expired = vi.hoisted(() => vi.fn());
vi.mock('../freshness.js', () => ({ expireItem: expired }));
vi.mock('../github.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../github.js')>()), expireGithub: vi.fn() }));

const { editFor } = await import('../service/edit.js');

const who = (acciones = true) => ({
  session: { login: 'persona', token: '' },
  access: { admin: false, repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } }] },
});
const edit = (on: 'issue' | 'pr', given: { title?: string; body?: string }, acciones = true) => editFor(who(acciones) as never, `${REPO}#27`, on, given);
const RONINS = 'Fixes ENG-12 <!-- ronin:work -->\n\nAntes.\n\n<!-- ronin:help -->\n<sub>ayuda</sub>';

beforeEach(async () => {
  vi.clearAllMocks();
  const project = { repo: REPO };
  at.code = new FakeCode();
  at.code.world.push(project, 'main');
  at.code.world.push(project, 'cupon', undefined, { from: 'main' });
  at.pr = await at.code.openChange({ project, branch: 'cupon', base: 'main', title: 'Cupón', body: RONINS });
  at.issues = new FakeIssues();
  at.issue = (await at.issues.create({ title: 'El total', body: 'Antes.', project }, 'k')).ref;
  at.offered = ['edit-pr', 'edit-issue'];
});

describe('editFor', () => {
  it("changes the pull request's title and leaves its description, as the person", async () => {
    // Arrange
    const write = vi.spyOn(at.code, 'updateChange');

    // Act
    await edit('pr', { title: 'Aplicar el cupón' });

    // Assert
    expect(await at.code.getChange(at.pr)).toMatchObject({ title: 'Aplicar el cupón', body: RONINS });
    expect(write).toHaveBeenCalledWith(at.pr, { title: 'Aplicar el cupón' }, PERSON);
    expect(expired).toHaveBeenCalledWith(REPO, [27], { files: false });
  });

  it("changes the issue's description, as the person", async () => {
    await edit('issue', { body: 'Que sume el envío.' });

    expect(await at.issues.get(at.issue)).toMatchObject({ title: 'El total', body: 'Que sume el envío.' });
  });

  it('keeps what ronin put in its own: the line of its work and its footer', async () => {
    // Act
    const lost = edit('pr', { body: 'Todo nuevo' });
    await expect(lost).rejects.toThrow('Fixes ENG-12');
    await edit('pr', { body: RONINS.replace('Antes.', 'Después.') });

    // Assert
    expect((await at.code.getChange(at.pr)).body).toContain('Después.');
  });

  it("doesn't replace a description longer than what the chat reads: its end would be lost", async () => {
    // Arrange
    await at.code.updateChange(at.pr, { body: 'a'.repeat(12_001) });

    // Act
    const asked = edit('pr', { body: 'Corta' });

    // Assert
    await expect(asked).rejects.toThrow('más larga de lo que se lee en el chat');
    expect((await at.code.getChange(at.pr)).body).toHaveLength(12_001);
  });

  it("is refused with the reason when the list doesn't offer it, and without the permission", async () => {
    // Arrange
    at.offered = [];

    // Act
    const closed = edit('pr', { title: 'Otro' });
    const notAllowed = edit('pr', { title: 'Otro' }, false);

    // Assert
    await expect(closed).rejects.toThrow('ya no está abierto');
    await expect(notAllowed).rejects.toThrow();
    expect((await at.code.getChange(at.pr)).title).toBe('Cupón');
  });
});
