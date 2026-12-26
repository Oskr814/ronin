// How much of an image has come (#1357), out of what Docker's API says while
// it pulls: a line per layer and event. The sizes come from its manifest, so
// the total is known from the start; what this machine already has doesn't count:
// neither what the installed version shares with it nor what Docker says it has.

interface Layer {
  size: number;
  got: number;
}

export interface Manifest {
  Descriptor?: { platform?: { architecture?: string } };
  SchemaV2Manifest?: { layers?: ManifestLayer[] };
  OCIManifest?: { layers?: ManifestLayer[] };
}
interface ManifestLayer {
  digest: string;
  size: number;
}

const shortId = (digest: string) => digest.replace('sha256:', '').slice(0, 12);

// `docker manifest inspect -v`: one per architecture, or the only one there is.
export function layersOf(manifests: Manifest | Manifest[], arch: string): Map<string, Layer> {
  const all = [manifests].flat();
  const mine = all.find((m) => m.Descriptor?.platform?.architecture === arch) ?? all[0];
  const layers = (mine?.SchemaV2Manifest ?? mine?.OCIManifest)?.layers ?? [];

  return new Map(layers.map((l) => [shortId(l.digest), { size: l.size, got: 0 }]));
}

export const isManifest = (line: object): line is Manifest | Manifest[] => Array.isArray(line) || 'Descriptor' in line;

// Docker only says a layer was already here once it gets to it: until then, the
// total would be the whole image's.
export function leaveOut(layers: Map<string, Layer>, installed: Map<string, Layer>): void {
  for (const id of installed.keys()) layers.delete(id);
}

const WHOLE = new Set(['Verifying Checksum', 'Download complete', 'Extracting', 'Pull complete']);

export interface PullEvent {
  id?: string;
  status?: string;
  error?: string;
  progressDetail?: { current?: number };
}

export function hear(layers: Map<string, Layer>, { id, status, progressDetail }: PullEvent): void {
  const layer = id ? layers.get(id) : undefined;
  if (!id || !layer || !status) return;

  if (status === 'Already exists') layers.delete(id);
  else if (status === 'Downloading') layer.got = Math.min(layer.size, progressDetail?.current ?? layer.got);
  else if (WHOLE.has(status)) layer.got = layer.size;
}

export function amount(layers: Map<string, Layer>): { bytes: number; total: number } {
  const all = [...layers.values()];

  return { bytes: all.reduce((sum, l) => sum + l.got, 0), total: all.reduce((sum, l) => sum + l.size, 0) };
}
