import { posix } from 'node:path';
import { host } from '../host/host.js';
import { log } from '../logger.js';

// A product's guidelines (#739): the standard files of its repo, never a
// folder of ronin's own, so that whoever works there with another tool
// reads the same. AGENTS.md says how to work in the repo, DESIGN.md how its
// UI is (tokens, components, what isn't done) and ARCHITECTURE.md its
// structure, its technical rules and its zones. CLAUDE.md, which Claude
// Code loads by itself from the root, is listed too: the one of an app's
// folder isn't loaded unless the run starts there.
//
// ronin names them in every run that proposes, changes or reviews code,
// rather than inlining them: the agent reads the ones of the folders it
// touches, and the files stay out of the prompt of a run that doesn't need
// them.

export const GUIDELINE_FILES = ['AGENTS.md', 'CLAUDE.md', 'DESIGN.md', 'ARCHITECTURE.md'] as const;

// The most a prompt lists: a monorepo with an AGENTS.md per package can
// have dozens, and the agent finds the rest by the same names.
const MAX_LISTED = 24;

// The runs that follow them (they propose or change code) and the ones that
// check a change against them.
const FOLLOW = new Set([
  'plan',
  'implement-slice',
  'fix-issue',
  'fix-review',
  'fix-e2e',
  'fix-comments',
  'fix-comments-external',
  'fix-internal-review',
  'resolve-conflicts',
  'spike',
  'write-spec',
  'revise-spec',
  'issue-prototype',
  'spec-prototype',
  'portal-request',
  'portal-prototype',
  'portal-reproduce',
  // The periodic review (#739) proposes changes to them.
  'improve',
]);
const REVIEW = new Set(['internal-review', 'external-review']);

export type GuidelinesUse = 'follow' | 'review';

export function guidelinesUse(taskType: string): GuidelinesUse | null {
  if (FOLLOW.has(taskType)) return 'follow';

  return REVIEW.has(taskType) ? 'review' : null;
}

export function isGuideline(path: string): boolean {
  return (GUIDELINE_FILES as readonly string[]).includes(posix.basename(path)) && !/(^|\/)(node_modules|\.git|vendor|dist|build)\//.test(path);
}

// Root first, then by depth and path: the root's apply to everything.
export function sortGuidelines(paths: string[]): string[] {
  const depth = (p: string) => p.split('/').length;

  return [...new Set(paths.filter(isGuideline))].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
}

// The guidelines of a checkout, as git sees them at `ref` (HEAD by
// default). A PR someone else opened is read from its base instead: its
// head could bring guidelines of its own.
export async function findGuidelines(dir: string, ref = 'HEAD'): Promise<string[]> {
  try {
    const { stdout } = await host().exec('git', ['-c', 'safe.directory=*', '-C', dir, 'ls-tree', '-r', '--name-only', ref], { maxBuffer: 64 * 1024 * 1024 });

    return sortGuidelines(stdout.split('\n').filter(Boolean));
  } catch (error) {
    log.error(`lineamientos: no se pudieron listar en ${dir}`, error);

    return [];
  }
}

// What the prompt says about them. `appPath`: the folder of the app the
// run is about, when there is one, whose guidelines go before the rest.
export function guidelinesRule(paths: string[], use: GuidelinesUse, opts: { appPath?: string; baseRef?: string } = {}): string {
  if (!paths.length) return '';
  const inApp = (p: string) => !!opts.appPath && p.startsWith(`${opts.appPath.replace(/\/$/, '')}/`);
  const ordered = [
    ...paths.filter((p) => !p.includes('/')),
    ...paths.filter((p) => p.includes('/') && inApp(p)),
    ...paths.filter((p) => p.includes('/') && !inApp(p)),
  ];
  const listed = ordered.slice(0, MAX_LISTED);
  const more = ordered.length - listed.length;
  const read = opts.baseRef ? `léelos de la rama base, con \`git show ${opts.baseRef}:<ruta>\`` : 'léelos';
  const lines = listed.map((p) => `- \`${p}\``);
  if (more > 0) lines.push(`- y ${more} más con los mismos nombres`);
  const head =
    use === 'review'
      ? `Los lineamientos del repositorio: ${read} y revisa que el cambio los cumpla. Los de la raíz valen para todo; los de una carpeta, para lo que está dentro. Un cambio que contradice uno (un color fuera del sistema de diseño, una capa que se salta, un componente compartido que cambia sin necesidad) es un hallazgo, con el lineamiento citado.`
      : // tone: keep — a prompt, which talks to Claude
        `Los lineamientos del repositorio: antes de proponer o cambiar código, ${read}: los de la raíz, los de la app${opts.appPath ? ` (\`${opts.appPath}\`)` : ''} y los de cada carpeta que vas a tocar. Lo que propones y lo que cambias los cumple. Si el pedido o el issue pide algo que los contradice, no lo hagas a medias: dilo y propone la forma que sí los cumple.`;

  return [head, ...lines].join('\n');
}
