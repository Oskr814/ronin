import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';

// Mermaid lays its diagrams out with elkjs by default, whose license
// (EPL-2.0) can't go with ronin's (GPL-3.0) in the image it publishes
// (#1381). What would load it gets dagre, also Mermaid's, so a diagram that
// asks for elk is drawn too. A build that still has elkjs fails: Mermaid
// may have moved it.
export function withoutElk(): Plugin {
  return {
    name: 'without-elk',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer?.includes('/mermaid/dist/') || !/^\.\/elk-\w+\.mjs$/.test(source)) return null;

      const chunks = dirname(importer);
      const dagre = readdirSync(chunks).find((name) => /^dagre-\w+\.mjs$/.test(name));

      return dagre ? join(chunks, dagre) : null;
    },
    generateBundle(_options, bundle) {
      const modules = Object.values(bundle).flatMap((file) => (file.type === 'chunk' ? file.moduleIds : []));
      if (modules.some((id) => id.includes('/elkjs/'))) this.error('elkjs quedó en el tablero, y su licencia no lo permite (without-elk.ts)');
    },
  };
}
