import { createSign } from 'node:crypto';
import { IntegrationError } from '../contract/errors.js';
import { config } from '@platform/config/config.js';

// ronin's GitHub App as a code connection's credential (#610): one of
// ronin's two identities on GitHub, with a service account's token. What's
// sealed in the connection is the App's secrets, as JSON; what the row's
// `config` says is which App and which installation. Every call goes with
// an installation token, good for an hour, minted with the App's JWT and
// minted again before it runs out (INSTALLATION_MARGIN_MS): every process
// keeps its own, and refreshes it with the connection's token
// (registry/boot.ts).

// What's sealed: the App's private key (PEM), the secret its webhooks are
// signed with and, when the App was made from its manifest, its OAuth
// client's id and secret.
export interface AppSecrets {
  privateKey: string;
  webhookSecret?: string;
  clientId?: string;
  clientSecret?: string;
}

// What the row's config says (`config.app`): the App's id and slug, and the
// installation that covers the workspace's repos. The bot's account id, once
// known.
export interface AppConfig {
  appId: string;
  slug: string;
  installationId: string;
  botId?: string;
}

const PEM_RE = /-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+-----END (?:RSA )?PRIVATE KEY-----/;

export function sealableSecrets(secrets: AppSecrets): string {
  if (!PEM_RE.test(secrets.privateKey)) throw new IntegrationError('invalid', 'la clave privada de la GitHub App no es una clave PEM');
  return JSON.stringify(secrets);
}

// The sealed value, opened: an App's secrets, or null when it's something
// else (a token).
export function appSecretsOf(value: string): AppSecrets | null {
  if (!value.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(value) as Partial<AppSecrets>;
    if (typeof parsed.privateKey !== 'string' || !PEM_RE.test(parsed.privateKey)) return null;
    return {
      privateKey: parsed.privateKey,
      ...(typeof parsed.webhookSecret === 'string' && parsed.webhookSecret ? { webhookSecret: parsed.webhookSecret } : {}),
      ...(typeof parsed.clientId === 'string' && parsed.clientId ? { clientId: parsed.clientId } : {}),
      ...(typeof parsed.clientSecret === 'string' && parsed.clientSecret ? { clientSecret: parsed.clientSecret } : {}),
    };
  } catch {
    return null;
  }
}

export function appConfigOf(config: Record<string, unknown>): AppConfig | null {
  const app = (config.app ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);
  const appId = str(app.appId);
  const slug = str(app.slug);
  const installationId = str(app.installationId);
  if (!appId || !slug || !installationId) return null;
  const botId = str(app.botId);
  return { appId, slug, installationId, ...(botId ? { botId } : {}) };
}

// The account the App writes as on GitHub.
export const botLogin = (slug: string) => `${slug}[bot]`;

// The address its commits carry, the one GitHub ties to the bot.
export const botEmail = (slug: string, botId?: string) => `${botId ? `${botId}+` : ''}${botLogin(slug)}@users.noreply.github.com`;

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

// The App's own JWT (RS256, ten minutes at most; a minute back for clock
// drift), good only for asking about the App and for installation tokens.
export function appJwt(appId: string, privateKey: string, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60;
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({ iat, exp: iat + 540, iss: appId }))}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey);
  return `${unsigned}.${base64url(signature)}`;
}

// A token minted with this much left is minted again: a run or a worker
// that takes it has at least that long.
export const INSTALLATION_MARGIN_MS = 15 * 60_000;

export interface InstallationToken {
  token: string;
  expiresAt: Date;
}

export interface AppFetch {
  (url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; text(): Promise<string> }>;
}

async function ask<T>(fetchFn: AppFetch, url: string, jwt: string, method = 'GET', body?: object): Promise<T> {
  let res: Awaited<ReturnType<AppFetch>>;
  try {
    res = await fetchFn(url, {
      method,
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new IntegrationError('transient', `GitHub no respondió: ${(error as Error).message}`, { cause: error });
  }
  const text = await res.text();
  if (res.status === 401) throw new IntegrationError('unauthorized', `la GitHub App no se pudo autenticar: ${text.slice(0, 200)}`);
  if (res.status === 404) throw new IntegrationError('not_found', `la GitHub App no tiene esa instalación (o se desinstaló): ${text.slice(0, 200)}`);
  if (res.status >= 500) throw new IntegrationError('transient', `GitHub respondió ${res.status}`);
  if (res.status >= 300) throw new IntegrationError('invalid', `GitHub respondió ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as T;
}

// An installation's token, for every repo the installation covers and
// every permission the App has; with `only`, less.
export async function mintInstallationToken(
  app: Pick<AppConfig, 'appId' | 'installationId'>,
  privateKey: string,
  opts: { baseUrl?: string; fetch?: AppFetch; now?: () => number; only?: { repositories: string[]; permissions: Record<string, 'read' | 'write'> } } = {},
): Promise<InstallationToken> {
  const now = opts.now ?? Date.now;
  const fetchFn = opts.fetch ?? (fetch as unknown as AppFetch);
  const base = (opts.baseUrl ?? config.githubApiUrl).replace(/\/+$/, '');
  const minted = await ask<{ token: string; expires_at: string }>(
    fetchFn,
    `${base}/app/installations/${app.installationId}/access_tokens`,
    appJwt(app.appId, privateKey, now()),
    'POST',
    opts.only,
  );
  return { token: minted.token, expiresAt: new Date(minted.expires_at) };
}

// The token of each connection's installation, kept until it's close to
// running out: asking again gives the same one meanwhile.
export class InstallationTokens {
  private readonly held = new Map<string, Promise<InstallationToken>>();

  constructor(private readonly opts: { baseUrl?: string; fetch?: AppFetch; now?: () => number } = {}) {}

  async token(connectionId: string, app: AppConfig, privateKey: string): Promise<string> {
    const now = (this.opts.now ?? Date.now)();
    const key = `${connectionId}:${app.appId}:${app.installationId}`;
    const held = this.held.get(key);
    if (held) {
      const current = await held.catch(() => null);
      if (current && current.expiresAt.getTime() - now > INSTALLATION_MARGIN_MS) return current.token;
      if (this.held.get(key) !== held) return this.token(connectionId, app, privateKey);
    }
    const pending = mintInstallationToken(app, privateKey, this.opts);
    this.held.set(key, pending);
    pending.catch(() => {
      if (this.held.get(key) === pending) this.held.delete(key);
    });
    return (await pending).token;
  }

  forget(): void {
    this.held.clear();
  }
}

// The one every process shares.
export const installationTokens = new InstallationTokens();
