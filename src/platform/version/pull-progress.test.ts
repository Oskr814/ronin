import { expect, it } from 'vitest';
import { amount, hear, isManifest, layersOf, leaveOut } from './pull-progress.js';

const id = (n: number) => String(n).repeat(12);
const layers = (...sizes: number[]) => ({ layers: sizes.map((size, i) => ({ digest: `sha256:${id(i + 1)}resto`, size })) });
const MANIFESTS = [
  { Descriptor: { platform: { architecture: 'arm64' } }, OCIManifest: layers(1, 1) },
  { Descriptor: { platform: { architecture: 'amd64' } }, SchemaV2Manifest: layers(100, 50, 30) },
];

it('counts what came of its architecture, without what the machine already had', () => {
  const read = layersOf(MANIFESTS, 'amd64');

  hear(read, { id: 'v2026.12.27-1', status: 'Pulling from oskr814/ronin' });
  hear(read, { id: id(1), status: 'Already exists' });
  hear(read, { id: id(2), status: 'Downloading', progressDetail: { current: 20 } });
  hear(read, { id: id(3), status: 'Download complete' });

  expect(amount(read)).toEqual({ bytes: 50, total: 80 });
});

it('does not go back while a layer is unpacked', () => {
  const read = layersOf(MANIFESTS[1], 'amd64');
  hear(read, { id: id(1), status: 'Verifying Checksum' });

  hear(read, { id: id(1), status: 'Extracting', progressDetail: { current: 3 } });

  expect(amount(read).bytes).toBe(100);
});

it('leaves out what the installed version shares, before Docker says anything', () => {
  const read = layersOf(MANIFESTS, 'amd64');
  const installed = { Descriptor: { platform: { architecture: 'amd64' } }, OCIManifest: layers(100, 50) };

  leaveOut(read, layersOf(installed, 'amd64'));

  expect(amount(read)).toEqual({ bytes: 0, total: 30 });
});

it('tells a manifest from an event', () => {
  expect([MANIFESTS, MANIFESTS[0]!, { id: id(1), status: 'Downloading' }].map(isManifest)).toEqual([true, true, false]);
});
