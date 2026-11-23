import { posix } from 'node:path';
import { host } from '../host/host.js';
import { log } from '../logger.js';
import { findGuidelines } from './guidelines.js';

// The zones of a repo (#739): what ARCHITECTURE.md marks as the team's, as
// careful or as shared, so that the scope of a change is decided by code from
// the files it touches, not by an agent reading what "sensitive" means.
//
// The format, a section of ARCHITECTURE.md:
//
//   ## Zonas
//
//   ### Del equipo
//   - `apps/api/Auth/**`: inicio de sesión y tokens
//
//   ### De cuidado
//   - `**/Migrations/**`: el esquema
//
//   ### Compartidas
//   - `packages/ui/**`: los componentes de todas las apps
//
// Each item starts with a glob in backticks; what follows is what it is.
// `**` crosses folders, `*` doesn't. The globs are relative to the folder of
// the ARCHITECTURE.md that declares them. The headings also go in English
// (Zones; Team, Careful, Shared).

export type ZoneLevel = 'team' | 'careful' | 'shared';

export interface Zone {
  level: ZoneLevel;
  // As written, and relative to the repo's root.
  glob: string;
  what: string;
  // The ARCHITECTURE.md it comes from.
  source: string;
}

const LEVELS: Array<[RegExp, ZoneLevel]> = [
  [/^(del\s+equipo|team)\b/i, 'team'],
  [/^(de\s+cuidado|careful)\b/i, 'careful'],
  [/^(compartidas?|shared)\b/i, 'shared'],
];

export function parseZones(markdown: string, source = 'ARCHITECTURE.md'): Zone[] {
  const base = posix.dirname(source) === '.' ? '' : `${posix.dirname(source)}/`;
  const zones: Zone[] = [];
  let inZones = false;
  let level: ZoneLevel | null = null;
  for (const line of markdown.split('\n')) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2 && !line.startsWith('###')) {
      inZones = /^(zonas|zones)\b/i.test(h2[1]);
      level = null;
      continue;
    }
    if (!inZones) continue;
    const h3 = /^###\s+(.+?)\s*$/.exec(line);
    if (h3) {
      level = LEVELS.find(([re]) => re.test(h3[1]))?.[1] ?? null;
      continue;
    }
    const item = /^\s*[-*]\s+`([^`]+)`\s*[:—–-]?\s*(.*)$/.exec(line);
    if (!item || !level) continue;
    const glob = item[1].trim().replace(/^\.\//, '');
    zones.push({ level, glob: glob.startsWith('/') ? glob.slice(1) : base + glob, what: item[2].trim(), source });
  }

  return zones;
}

export function globRegex(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length;) {
    if (glob.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 3;
    } else if (glob.startsWith('**', i)) {
      out += '.*';
      i += 2;
    } else if (glob[i] === '*') {
      out += '[^/]*';
      i += 1;
    } else if (glob[i] === '?') {
      out += '[^/]';
      i += 1;
    } else {
      out += glob[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }

  return new RegExp(`^${out}$`);
}

export interface ZoneHit {
  zone: Zone;
  path: string;
}

// The zones the paths fall in, each with the first path that fell in it.
export function zonesTouched(paths: string[], zones: Zone[]): ZoneHit[] {
  const hits: ZoneHit[] = [];
  for (const zone of zones) {
    const re = globRegex(zone.glob);
    const path = paths.find((p) => re.test(p));
    if (path) hits.push({ zone, path });
  }

  return hits;
}

// The zones every ARCHITECTURE.md of a checkout declares, as git sees them
// at `ref`. A file that doesn't read is skipped: no zones is "nothing
// marked", which the scope rules still handle by size and by what's new.
export async function readZones(dir: string, ref = 'HEAD'): Promise<Zone[]> {
  const files = (await findGuidelines(dir, ref)).filter((p) => posix.basename(p) === 'ARCHITECTURE.md');
  const zones: Zone[] = [];
  for (const file of files) {
    try {
      const { stdout } = await host().exec('git', ['-c', 'safe.directory=*', '-C', dir, 'show', `${ref}:${file}`], { maxBuffer: 8 * 1024 * 1024 });
      zones.push(...parseZones(stdout, file));
    } catch (error) {
      log.error(`zonas: no se pudo leer ${file}`, error);
    }
  }

  return zones;
}
