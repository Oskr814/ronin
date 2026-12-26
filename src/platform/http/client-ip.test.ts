import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { clientIp, trustedProxies } from './client-ip.js';

const error = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { info: vi.fn(), error } }));

const ip = (remoteAddress: string | undefined, headers: Record<string, string> = {}, proxies = '') =>
  clientIp({ headers, socket: { remoteAddress } } as unknown as IncomingMessage, trustedProxies(proxies));

describe('clientIp', () => {
  it('ignores the headers of whoever connects without a proxy', () => {
    const headers = { 'x-forwarded-for': '1.1.1.1', 'cf-connecting-ip': '2.2.2.2' };

    expect(ip('203.0.113.9', headers)).toBe('203.0.113.9');
    expect(ip('::ffff:203.0.113.9', headers)).toBe('203.0.113.9');
    expect(ip('2001:db8::9', headers)).toBe('2001:db8::9');
  });

  it('takes the address the proxy wrote, not the ones the client sent before it', () => {
    expect(ip('172.18.0.1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' })).toBe('203.0.113.9');
    expect(ip('::1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9, 192.168.1.5' })).toBe('203.0.113.9');
    expect(ip('127.0.0.1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9', 'cf-connecting-ip': '1.1.1.1' })).toBe('203.0.113.9');
    expect(ip('127.0.0.1', { 'x-forwarded-for': '203.0.113.9:51000' })).toBe('203.0.113.9');
    expect(ip('127.0.0.1', { 'x-forwarded-for': '[2001:db8::9]:51000' })).toBe('2001:db8::9');
  });

  it('tells the people of the tailnet apart, behind tailscale serve', () => {
    expect(ip('127.0.0.1', { 'x-forwarded-for': '100.101.102.103' })).toBe('100.101.102.103');
  });

  it("uses Cloudflare's header only when the proxies say nothing else", () => {
    expect(ip('127.0.0.1', { 'x-forwarded-for': '10.0.0.4', 'cf-connecting-ip': '203.0.113.9' })).toBe('203.0.113.9');
    expect(ip('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' })).toBe('203.0.113.9');
    expect(ip('127.0.0.1', { 'cf-connecting-ip': 'cualquier cosa' })).toBe('127.0.0.1');
  });

  it('stops at what is not an address', () => {
    expect(ip('127.0.0.1', { 'x-forwarded-for': '203.0.113.9, unknown, 10.0.0.4' })).toBe('10.0.0.4');
    expect(ip(undefined, { 'x-forwarded-for': '203.0.113.9' })).toBe('desconocida');
  });

  it('trusts only the proxies it was told, and this machine', () => {
    const headers = { 'x-forwarded-for': '203.0.113.9' };

    expect(ip('198.51.100.7', headers, '198.51.100.0/24')).toBe('203.0.113.9');
    expect(ip('10.0.0.4', headers, '198.51.100.0/24')).toBe('10.0.0.4');
    expect(ip('127.0.0.1', headers, '198.51.100.7')).toBe('203.0.113.9');
  });

  it('leaves out what is not a range, and says so', () => {
    error.mockClear();

    expect(ip('198.51.100.7', { 'x-forwarded-for': '203.0.113.9' }, 'proxy.local, 10.0.0.0/99, 198.51.100.7')).toBe('203.0.113.9');
    expect(error.mock.calls.map(([said]) => said)).toEqual([expect.stringContaining('proxy.local'), expect.stringContaining('10.0.0.0/99')]);
  });
});
