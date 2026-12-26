import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { IssueDraft, ReportPlace } from '../types.js';

const config = vi.hoisted(() => ({ version: 'v2026.12.25-6' as string | null, mode: 'team', agentUidBase: 20000, githubApiUrl: 'https://api.github.com' }));
vi.mock('@platform/config/config.js', () => ({ config }));
const { FIELDS, formUrl, INSTALLS, installOf, issueBody } = await import('../template.js');
const { sendIssue } = await import('../create.js');
const { closest, similarIssues, termsOf } = await import('../similar.js');

const draft = (more: Partial<IssueDraft> = {}): IssueDraft => ({
  title: 'El chat dice «no existe»',
  what: 'No carga',
  steps: '1. Abrir un issue',
  cause: '',
  logs: '',
  ...more,
});
const place: ReportPlace = { page: 'item', browser: 'Firefox' };
const answers = (...all: Array<[number, unknown]>) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const [status, body] = all.shift()!;

    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;

  return { fetcher, calls };
};

describe('the issue of a report', () => {
  // A field added, renamed or taken out of the form fails here.
  it('has the fields and options of the form of the repository', () => {
    const form = readFileSync('.github/ISSUE_TEMPLATE/bug.yml', 'utf8');
    const ids = [...form.matchAll(/^ {4}id: (\w+)$/gm)].map((m) => m[1]);
    const labels = [...form.matchAll(/^ {6}label: (.+)$/gm)].map((m) => m[1]);
    const options = [...form.matchAll(/^ {8}- (.+)$/gm)].map((m) => m[1]);

    expect(Object.fromEntries(ids.map((id, i) => [id, labels[i]]))).toEqual(FIELDS);
    expect(options).toEqual(Object.values(INSTALLS));
  });

  it('writes the body as the form does, with the cause only when there is one', () => {
    const plain = issueBody(draft(), place);
    const full = issueBody(draft({ cause: 'Puede que la ruta falte', logs: 'a\n```\nb' }), place);

    expect(plain).toContain('### Dónde corre ronin\n\nDocker, en un servidor\n\n### Versión\n\nv2026.12.25-6, ');
    expect(plain).toMatch(/### Logs\n\n_No response_$/);
    expect(plain).not.toContain('Causa');
    expect(full).toContain('### Causa probable (sin confirmar)\n\nPuede que la ruta falte');
    expect(full).toMatch(/````text\na\n```\nb\n````$/);
  });

  it('says where it runs', () => {
    expect(installOf()).toBe(INSTALLS.docker);
    config.githubApiUrl = 'http://127.0.0.1:3971';
    expect(installOf()).toBe(INSTALLS.demo);
    config.githubApiUrl = 'https://api.github.com';
  });

  it('leaves out of the address what does not fit, and says so', () => {
    const short = formUrl(draft({ cause: 'La ruta' }), place);
    const long = formUrl(draft({ logs: 'x'.repeat(9000) }), place);

    expect(new URL(short.url).searchParams.get('what')).toBe('No carga\n\n**Causa probable (sin confirmar):** La ruta');
    expect(short.left).toEqual([]);
    expect(long.left).toEqual(['logs']);
    expect(long.url.length).toBeLessThan(7000);
  });
});

describe('sendIssue', () => {
  it('creates it as the person, without the credentials it carried', async () => {
    const { fetcher, calls } = answers([201, { number: 1460, html_url: 'https://github.com/Oskr814/ronin/issues/1460' }]);

    const sent = await sendIssue(draft({ logs: `token ghp_${'a'.repeat(36)}` }), place, 'person-token', fetcher);

    expect(sent).toEqual({ created: true, number: 1460, url: 'https://github.com/Oskr814/ronin/issues/1460' });
    expect(calls[0]!.url).toBe('https://api.github.com/repos/Oskr814/ronin/issues');
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer person-token');
    expect(String(calls[0]!.init.body)).not.toContain('ghp_');
  });

  it('goes by the form without an account, or when GitHub refuses the one there is', async () => {
    const { fetcher, calls } = answers([403, {}]);

    const without = await sendIssue(draft(), place, null, fetcher);
    const refused = await sendIssue(draft(), place, 'fine-grained', fetcher);

    expect(calls).toHaveLength(1);
    expect(without).toMatchObject({ created: false, refused: false });
    expect(refused).toMatchObject({ created: false, refused: true, url: expect.stringContaining('issues/new?template=bug.yml') });
  });
});

describe('the issues like it', () => {
  const issue = (number: number, title: string, more = {}) => ({
    number,
    title,
    body: '',
    html_url: `https://github.com/Oskr814/ronin/issues/${number}`,
    state: 'open' as const,
    created_at: '2026-12-20T00:00:00Z',
    closed_at: null,
    ...more,
  });

  it('searches the words that say something, never a repository or an address', () => {
    const terms = termsOf('La conversación de contoso/pagos no carga cuando abro pagos, avisa persona@gmail.com', ['contoso/pagos']);

    expect(terms).toEqual(['conversación', 'carga', 'avisa', 'abro']);
  });

  it('keeps the ones that share enough, the closest first', () => {
    const found = [
      issue(1, 'La caja no crece'),
      issue(2, 'El chat no carga'),
      issue(3, 'La conversación del chat no carga', { state: 'closed', closed_at: '2026-12-22T00:00:00Z' }),
    ];

    const like = closest(found, ['conversación', 'carga', 'chat']);

    expect(like.map((i) => [i.number, i.open, i.at])).toEqual([
      [3, false, '2026-12-22T00:00:00Z'],
      [2, true, '2026-12-20T00:00:00Z'],
    ]);
  });

  it('searches without the account when it cannot read there, and says when it could not', async () => {
    const twice = answers([401, {}], [200, { items: [issue(2, 'La conversación no carga')] }]);
    const down = answers([503, {}]);

    const found = await similarIssues('La conversación no carga', [], 'old', twice.fetcher);
    const none = await similarIssues('La conversación no carga', [], null, down.fetcher);

    expect(found).toHaveLength(1);
    expect(new Headers(twice.calls[1]!.init.headers).get('authorization')).toBeNull();
    expect(none).toBeNull();
  });
});
