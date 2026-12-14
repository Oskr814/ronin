import { describe, expect, it } from 'vitest';
import { allowedHost, imageUrl, mdImageHosts, publicHost } from './md-images.js';

describe('mdImageHosts', () => {
  it('always includes Sonar, and the extras from .env', () => {
    expect(mdImageHosts([])).toEqual(['sonarsource.github.io', 'sonarcloud.io']);
    expect(mdImageHosts(['Example.COM', 'sonarcloud.io'])).toEqual(['sonarsource.github.io', 'sonarcloud.io', 'example.com']);
  });
});

describe('imageUrl', () => {
  it('keeps https on an allowed host, and nothing else', () => {
    expect(imageUrl('https://sonarsource.github.io/v2/qg.png')?.hostname).toBe('sonarsource.github.io');
    expect(imageUrl('https://cdn.sonarcloud.io/a.png')?.hostname).toBe('cdn.sonarcloud.io');
    expect(imageUrl('http://sonarsource.github.io/a.png')).toBeNull();
    expect(imageUrl('https://evil.example/a.png')).toBeNull();
    expect(imageUrl('https://user:pass@sonarsource.github.io/a.png')).toBeNull();
  });
});

describe('allowedHost', () => {
  it('matches the host and its subdomains, not a suffix of another name', () => {
    expect(allowedHost('sonarsource.github.io')).toBe(true);
    expect(allowedHost('cdn.sonarcloud.io')).toBe(true);
    expect(allowedHost('notsonarsource.github.io.evil.example')).toBe(false);
  });
});

describe('publicHost', () => {
  it('refuses loopback and private addresses', async () => {
    expect(await publicHost('127.0.0.1')).toBe(false);
    expect(await publicHost('10.0.0.1')).toBe(false);
    expect(await publicHost('192.168.1.1')).toBe(false);
    expect(await publicHost('::1')).toBe(false);
    expect(await publicHost('8.8.8.8')).toBe(true);
  });
});
