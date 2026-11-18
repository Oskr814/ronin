import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { expectIntegrationError } from '../contract-tests/common.js';
import { appConfigOf, appJwt, appSecretsOf, botEmail, botLogin, INSTALLATION_MARGIN_MS, InstallationTokens, sealableSecrets, type AppFetch } from './app.js';

// ronin's GitHub App as a credential (#610): what's sealed and what the
// row says, the App's JWT, and the installation tokens it mints and keeps.

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const APP = { appId: '123', slug: 'ronin-tienda', installationId: '456' };

describe('the App as a credential', () => {
  it('seals its secrets as JSON, and opens only an App’s', () => {
    const sealed = sealableSecrets({ privateKey, webhookSecret: 'whs' });

    expect(appSecretsOf(sealed)).toEqual({ privateKey, webhookSecret: 'whs' });
    expect(appSecretsOf('ghp_un_token')).toBeNull();
    expect(appSecretsOf('{"privateKey":"no es una clave"}')).toBeNull();
    expect(() => sealableSecrets({ privateKey: 'no es una clave' })).toThrow('no es una clave PEM');
  });

  it('reads which App and installation from the row, and names its bot', () => {
    expect(appConfigOf({ app: { appId: 123, slug: 'ronin-tienda', installationId: '456', botId: 789 } })).toEqual({ ...APP, botId: '789' });
    expect(appConfigOf({ app: { appId: '123', slug: 'ronin-tienda' } })).toBeNull();
    expect(appConfigOf({})).toBeNull();
    expect(botLogin('ronin-tienda')).toBe('ronin-tienda[bot]');
    expect(botEmail('ronin-tienda', '789')).toBe('789+ronin-tienda[bot]@users.noreply.github.com');
  });

  it('signs its JWT with its key: issued a minute back, for nine minutes, by the App', () => {
    const now = Date.parse('2026-11-18T12:00:00Z');

    const [header, payload, signature] = appJwt('123', privateKey, now).split('.');

    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toEqual({ iat: now / 1000 - 60, exp: now / 1000 - 60 + 540, iss: '123' });
    expect(createVerify('RSA-SHA256').update(`${header}.${payload}`).verify(publicKey, Buffer.from(signature!, 'base64url'))).toBe(true);
  });
});

describe('InstallationTokens', () => {
  function github() {
    let now = Date.parse('2026-11-18T12:00:00Z');
    const asked: string[] = [];
    let fail = 0;
    const fetchFn: AppFetch = async (url, init) => {
      asked.push(`${init.method} ${url} ${init.headers.Authorization?.split('.')[0]?.slice(0, 13)}`);
      if (fail-- > 0) return { status: 404, text: async () => '{"message":"Not Found"}' };
      return { status: 201, text: async () => JSON.stringify({ token: `ghs_${asked.length}`, expires_at: new Date(now + 60 * 60_000).toISOString() }) };
    };
    const tokens = new InstallationTokens({ baseUrl: 'https://api.example.com', fetch: fetchFn, now: () => now });
    return { tokens, asked, tick: (ms: number) => (now += ms), failNext: () => (fail = 1) };
  }

  it('mints a token with the App’s JWT, and keeps it while it has more than the margin left', async () => {
    const gh = github();

    const first = await gh.tokens.token('1', APP, privateKey);
    gh.tick(60 * 60_000 - INSTALLATION_MARGIN_MS - 60_000);
    const kept = await gh.tokens.token('1', APP, privateKey);
    gh.tick(2 * 60_000);
    const renewed = await gh.tokens.token('1', APP, privateKey);

    expect([first, kept, renewed]).toEqual(['ghs_1', 'ghs_1', 'ghs_2']);
    expect(gh.asked).toEqual([
      'POST https://api.example.com/app/installations/456/access_tokens Bearer eyJhbG',
      'POST https://api.example.com/app/installations/456/access_tokens Bearer eyJhbG',
    ]);
  });

  it('mints once for calls at the same time, and a failure is not kept', async () => {
    const gh = github();
    gh.failNext();

    await expectIntegrationError(gh.tokens.token('1', APP, privateKey), 'not_found');
    const both = await Promise.all([gh.tokens.token('1', APP, privateKey), gh.tokens.token('1', APP, privateKey)]);

    expect(both).toEqual(['ghs_2', 'ghs_2']);
    expect(gh.asked).toHaveLength(2);
  });
});
