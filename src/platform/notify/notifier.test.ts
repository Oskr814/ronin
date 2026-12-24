import { describe, it, expect, vi, beforeEach } from 'vitest';

const config = vi.hoisted(() => ({
  gmailUser: 'ronin@example.com',
  gmailAppPassword: 'app-password',
  notifyTo: 'human@example.com',
  githubWebUrl: 'https://github.com',
}));
vi.mock('../config/config.js', () => ({ config }));

const recipientsFor = vi.fn();
vi.mock('./notifications.js', () => ({ recipientsFor: (...args: unknown[]) => recipientsFor(...args) }));

const sendMail = vi.fn();
const createTransport = vi.fn(() => ({ sendMail }));
vi.mock('nodemailer', () => ({
  default: { createTransport: () => createTransport() },
}));

const recordBlock = vi.fn();
vi.mock('../state/local-state.js', () => ({ recordBlock: (...args: unknown[]) => recordBlock(...args) }));

const { notifyBlocker, blockerMailLines, blockedItemNumber, blockedItemKey, sendMail: sendOther } = await import('./notifier.js');

beforeEach(() => {
  vi.clearAllMocks();
  config.gmailUser = 'ronin@example.com';
  config.githubWebUrl = 'https://github.com';
  sendMail.mockResolvedValue(undefined);
  recipientsFor.mockResolvedValue('equipo@example.com');
  recordBlock.mockResolvedValue(undefined);
});

describe('notifyBlocker', () => {
  it('sends an email with the blocker details', async () => {
    await notifyBlocker({ issueUrl: 'https://x/issues/1', prUrl: 'https://x/pull/2', reason: 'algo se rompió' });

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'human@example.com', subject: expect.stringContaining('algo se rompió') }));
  });

  // Regression: an earlier version let a transport failure here propagate,
  // which crashed callers outside runIssueStep's safety net (e.g.
  // startApprovedSpecs/discoverDelegatedIssues in tick.ts) over nothing more
  // than a failed *notification about* an unrelated failure.
  it('never rejects when the mail transport fails', async () => {
    sendMail.mockRejectedValueOnce(new Error('SMTP timeout'));

    await expect(notifyBlocker({ issueUrl: 'https://x/issues/1', reason: 'algo se rompió' })).resolves.toBeUndefined();
  });

  it.each([
    ['github.com', 'https://github.com', 'https://github.com/northwind/shoppingcart/issues/7'],
    ['the configured web', 'http://127.0.0.1:3971', 'http://127.0.0.1:3971/northwind/shoppingcart/issues/7'],
  ])('sends it to who chose blockers for the repo of an issue on %s', async (_, web, issueUrl) => {
    config.githubWebUrl = web;

    await notifyBlocker({ issueUrl, reason: 'algo se rompió' });

    expect(recipientsFor).toHaveBeenCalledWith('northwind/shoppingcart', undefined, 'bloqueo');
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'equipo@example.com' }));
  });

  it('keeps the block but sends nothing without an email account, as in personal mode (#503)', async () => {
    config.gmailUser = '';

    await notifyBlocker({ issueUrl: 'https://github.com/a/b/issues/7', reason: 'falta información' });

    expect(recordBlock).toHaveBeenCalledWith('7', expect.objectContaining({ reason: 'falta información' }), expect.any(Number));
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('tells whoever sends any other email that there is no account', async () => {
    config.gmailUser = '';

    const sending = sendOther({ to: 'persona@gmail.com', subject: 'Hola', text: 'Hola' });

    await expect(sending).rejects.toThrow(/no hay correo configurado/);
  });
});

describe('notifyBlocker — what a run that stopped left (#1189)', () => {
  const stop = {
    issueUrl: 'https://x/issues/228',
    reason: 'ronin necesita información para seguir con este issue',
    excerpt: 'Falta el permiso del bucket.',
    waitingFor: 'answer' as const,
    questions: [{ text: '¿Dónde se guarda el CSV?', options: ['En el bucket', 'Se descarga'] }],
    slice: { index: 1, title: 'Exportar a CSV' },
    dashboardUrl: 'https://tablero.example.com/contoso/contoso/issues/228',
  };

  it('keeps its questions and its slice for the dashboard', async () => {
    await notifyBlocker(stop);

    expect(recordBlock).toHaveBeenCalledWith(
      '228',
      expect.objectContaining({ excerpt: 'Falta el permiso del bucket.', waitingFor: 'answer', questions: stop.questions, slice: stop.slice }),
      expect.any(Number),
    );
  });

  it('emails the slice, the questions with their answers, and sends to the tablero instead of the issue', () => {
    const text = blockerMailLines(stop).join('\n');

    expect(text).toContain('Parte: 2, Exportar a CSV');
    expect(text).toContain('1. ¿Dónde se guarda el CSV?\n   (En el bucket · Se descarga)');
    expect(text).toContain('Se responde en el tablero: https://tablero.example.com/contoso/contoso/issues/228');
  });

  it('names the checks that fail, each with its link when it has one', () => {
    const checks = [{ name: 'test', url: 'https://ci.example.com/jobs/1' }, { name: 'lint' }];

    const text = blockerMailLines({ issueUrl: stop.issueUrl, reason: 'La misma falla se repite', checks }).join('\n');

    expect(text).toContain('Checks que fallan:\n- test: https://ci.example.com/jobs/1\n- lint');
  });

  it('asks to mark a task as done in the tablero', () => {
    const text = blockerMailLines({ ...stop, waitingFor: 'task', questions: [] }).join('\n');

    expect(text).toContain('Cuando esté hecho, márcalo en el tablero');
    expect(text).not.toContain('Preguntas');
  });
});

describe('notifyBlocker — reason kept for the dashboard', () => {
  it('keeps the reason under the blocked issue', async () => {
    await notifyBlocker({
      issueUrl: 'https://github.com/a/b/issues/401',
      prUrl: 'https://github.com/a/b/pull/409',
      reason: 'e2e falla 3 veces',
      excerpt: 'Pull request #409, 3 intentos',
    });
    expect(recordBlock).toHaveBeenCalledWith(
      '401',
      {
        reason: 'e2e falla 3 veces',
        url: 'https://github.com/a/b/issues/401',
        prUrl: 'https://github.com/a/b/pull/409',
        excerpt: 'Pull request #409, 3 intentos',
        at: expect.any(String),
      },
      expect.any(Number),
    );
  });

  it('keeps its cause, for the block of the model that Métricas groups by (#839)', async () => {
    await notifyBlocker({ issueUrl: 'https://github.com/a/b/issues/401', reason: 'e2e falla 3 veces', cause: 'same_failure' });

    expect(recordBlock).toHaveBeenCalledWith('401', expect.objectContaining({ cause: 'same_failure' }), expect.any(Number));
  });

  it('keeps nothing for a release, which has no issue or PR', async () => {
    await notifyBlocker({ issueUrl: 'https://github.com/a/b/releases/tag/v1.2.3', reason: 'la novedad falló' });
    expect(recordBlock).not.toHaveBeenCalled();
    expect(sendMail).toHaveBeenCalled();
  });

  it('still sends the email when the reason cannot be kept', async () => {
    recordBlock.mockRejectedValueOnce(new Error('disk full'));
    await expect(notifyBlocker({ issueUrl: 'https://github.com/a/b/issues/1', reason: 'x' })).resolves.toBeUndefined();
    expect(sendMail).toHaveBeenCalled();
  });
});

describe('blockedItemKey', () => {
  it("is a GitHub issue's number, or the key of another tracker's work, which has none", () => {
    const github = blockedItemKey('https://github.com/a/b/issues/401');
    const linear = blockedItemKey('https://linear.app/northwind/issue/ENG-12/el-total-del-carrito');
    const jira = blockedItemKey('https://northwind.atlassian.net/browse/TIE-7');
    const other = blockedItemKey('https://github.com/a/b/releases/tag/v1.2.3');

    expect([github, linear, jira, other]).toEqual(['401', 'ENG-12', 'TIE-7', null]);
  });
});

describe('blockedItemNumber', () => {
  it('reads the number of an issue or a PR', () => {
    expect(blockedItemNumber('https://github.com/a/b/issues/401')).toBe(401);
    expect(blockedItemNumber('https://github.com/a/b/pull/74')).toBe(74);
    expect(blockedItemNumber('https://github.com/a/b/pull/74#issuecomment-1')).toBe(74);
  });

  it('is null for anything else', () => {
    expect(blockedItemNumber('https://github.com/a/b/releases/tag/v1.2.3')).toBeNull();
    expect(blockedItemNumber('https://github.com/a/b/issues/12abc')).toBeNull();
  });
});
