import { beforeEach, describe, expect, it, vi } from 'vitest';

// What a PR's preview printed, read from the chat (#1146): only while it's
// up, for who may act in the repository, and with no credential in it.

const h = vi.hoisted(() => ({
  acciones: true,
  services: vi.fn(async (..._: unknown[]) => 'api | escucha'),
  processes: vi.fn(async (..._: unknown[]) => '==> web.log <==\nlisto'),
}));

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [] }));
vi.mock('@domains/access/team.js', () => ({ teamAccess: async () => ({}), can: () => h.acciones }));
vi.mock('@domains/runtime/app.js', () => ({ serviceLogs: h.services }));
vi.mock('@domains/runtime/preview-vars.js', () => ({ previewVarsOf: async () => ({ CLAVE: 'x' }) }));
vi.mock('../preview/repair.js', () => ({ failureLogs: h.processes }));
vi.mock('../preview/state.js', () => ({
  readPreviewOf: async (pr: number) => (pr === 51 ? { status: 'up', dir: '/w/51' } : { status: 'paused', dir: '/w/53' }),
}));

const { logsOfPreview } = await import('../preview/logs.js');

describe("a preview's logs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.acciones = true;
  });

  it('are the end of its processes and of every service, or of one', async () => {
    // Act
    const all = await logsOfPreview(51, 'persona', {});
    const one = await logsOfPreview(51, 'persona', { service: 'api', lines: 20 });

    // Assert
    expect(all.log).toBe('==> web.log <==\nlisto\n\napi | escucha');
    expect(one.log).toBe('api | escucha');
    expect(h.services.mock.calls).toEqual([
      ['/w/51', 'all', { CLAVE: 'x' }, 100],
      ['/w/51', ['api'], { CLAVE: 'x' }, 20],
    ]);
  });

  it('hide what looks like a credential, also in what is cut', async () => {
    // Arrange
    h.services.mockResolvedValueOnce(`postgres://app:clave-larga@db/tienda ${'x'.repeat(15_990)}`);

    // Act
    const { log } = await logsOfPreview(51, 'persona', { service: 'api' });

    // Assert
    expect(log.startsWith('[…principio recortado]')).toBe(true);
    expect(log).not.toContain('larga');
  });

  it('are refused with the preview paused, to who has no acciones, and for a service that is not there', async () => {
    // Act
    const paused = logsOfPreview(53, 'persona', {});
    await expect(paused).rejects.toThrow('no está arriba');
    h.services.mockRejectedValueOnce(new Error('no such service: nada'));
    const missing = logsOfPreview(51, 'persona', { service: 'nada' });
    await expect(missing).rejects.toThrow('¿es un servicio de su compose?');
    h.acciones = false;
    const stranger = logsOfPreview(51, 'persona', {});

    // Assert
    await expect(stranger).rejects.toThrow('no tiene permiso de acciones');
  });
});
