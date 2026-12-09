import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '../db/use-test-db.js';
import { config } from '../config/config.js';

const sendMail = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../notify/notifier.js', () => ({ sendMail }));
vi.mock('../notify/notifications.js', () => ({ teamTo: async () => 'equipo@example.com' }));

useTestDb(['quotas']);

const { loginBack, loginLostError, recordLoginLost, LOGIN_RETRY_MS } = await import('./agent-login.js');
const { quotaFor } = await import('../quotas/quotas.js');

const HINT = 'Vuelve a iniciar sesión con `codex login --device-auth`.';
const at = (minutes: number) => new Date(Date.parse('2026-12-09T12:00:00Z') + minutes * 60_000);

beforeEach(() => {
  sendMail.mockClear();
  (config as { gmailUser: string }).gmailUser = 'ronin@example.com';
});

describe('an agent account that lost its login (#921)', () => {
  it('waits like a quota that ran out, with its hint, and tries again in a while', async () => {
    // Act
    const lost = await recordLoginLost('codex', 'equipo', HINT, at(0));

    // Assert
    expect(lost.resetAt).toBe(new Date(at(0).getTime() + LOGIN_RETRY_MS).toISOString());
    expect(await quotaFor('codex:equipo', at(1))).toMatchObject({ state: 'exhausted', reason: 'login', hint: HINT, resetEstimated: true });
    expect((await quotaFor('codex:equipo', at(31))).state).toBe('available');
  });

  it('tells it once each time it is lost, not on every retry', async () => {
    // Act
    await recordLoginLost('codex', 'equipo', HINT, at(0));
    await recordLoginLost('codex', 'equipo', HINT, at(31));
    await recordLoginLost('codex', 'equipo', HINT, at(62));

    // Assert
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]).toEqual([
      expect.objectContaining({ to: 'equipo@example.com', subject: '[ronin] la cuenta de Codex equipo perdió su sesión', text: expect.stringContaining(HINT) }),
    ]);
  });

  it('is back with a run that works, and the next time it is lost it tells it again', async () => {
    // Arrange
    await recordLoginLost('codex', 'equipo', HINT, at(0));

    // Act
    await loginBack('codex', 'equipo', at(31));
    await recordLoginLost('codex', 'equipo', HINT, at(120));

    // Assert
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect((await quotaFor('codex:equipo', at(121))).reason).toBe('login');
  });

  it("doesn't touch an account that only ran out of quota", async () => {
    // Arrange
    const { recordCodexLimit } = await import('../integrations/codex/quota.js');
    await recordCodexLimit('equipo', at(60).toISOString(), at(0));

    // Act
    await loginBack('codex', 'equipo', at(1));

    // Assert
    expect((await quotaFor('codex:equipo', at(2))).state).toBe('exhausted');
  });

  it('is an unauthorized error with the hint and when it tries again', () => {
    // Act
    const error = loginLostError('claude', 'main', { resetAt: at(30).toISOString(), hint: 'Saca un token nuevo.' });

    // Assert
    expect(error.code).toBe('unauthorized');
    expect(error.message).toBe('la cuenta de Claude main no tiene sesión. Saca un token nuevo.');
    expect(error.resetAt).toEqual(at(30));
  });
});
