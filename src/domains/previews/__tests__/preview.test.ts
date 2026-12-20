import { describe, it, expect, vi } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent' } }));

import {
  chooseManifest,
  describeTtl,
  parsePreviewData,
  previewPorts,
  previewPrFromDirName,
  renderDataAdjusted,
  renderPreviewData,
  renderPreviewFailed,
  renderPreviewReady,
  resolvePreviewArgs,
  undeclaredAppFolders,
  untouchedAppNote,
} from '../preview.js';
import { appsTouched } from '@domains/runtime/manifest.js';
import type { AppDefinition, TemplateContext } from '@domains/runtime/types.js';

const app = {
  steps: [
    { compose: 'up' },
    { run: 'psql -p {{ports.postgres.5432}}' },
    { wait: 'http://127.0.0.1:{{ports.web.80}}/swagger' },
    { start: 'vite --port {{port.backoffice}}', name: 'backoffice', env: { VITE_API_URL: '{{public.ports.web.80}}' } },
  ],
} as unknown as AppDefinition;

const ctx: TemplateContext = {
  ports: { web: { '80': 41234 }, postgres: { '5432': 41235 } },
  port: { backoffice: 5173 },
  compose: '',
  dir: '/w',
  publicHost: 'runner.tail.ts.net',
};

describe('previewPorts', () => {
  it('publishes the page first, then only what the manifest marks as public', () => {
    expect(previewPorts({ app, ctx, baseUrl: 'http://127.0.0.1:5173' })).toEqual([5173, 41234]);
  });

  it('also publishes a loopback URL a start step hands to the browser, with no public marker', () => {
    const loopback = {
      steps: [
        { run: 'curl http://127.0.0.1:{{ports.postgres.5432}}' },
        { start: 'vite', name: 'backoffice', env: { VITE_API_URL: 'http://127.0.0.1:{{ports.web.80}}' } },
      ],
    } as unknown as AppDefinition;
    expect(previewPorts({ app: loopback, ctx, baseUrl: 'http://127.0.0.1:5173' })).toEqual([5173, 41234]);
  });

  it('does not list the page twice when it is also marked public', () => {
    const both = { ...app, steps: [{ start: 'x', name: 'x', env: { SELF: '{{public.port.backoffice}}' } }] } as unknown as AppDefinition;
    expect(previewPorts({ app: both, ctx, baseUrl: 'http://127.0.0.1:5173' })).toEqual([5173]);
  });

  it('refuses a baseUrl without an explicit port', () => {
    expect(() => previewPorts({ app, ctx, baseUrl: 'http://127.0.0.1' })).toThrow(/puerto explícito/);
  });
});

describe('previewPrFromDirName', () => {
  it('reads only preview worktree directories', () => {
    expect(previewPrFromDirName('preview-pr-818')).toBe(818);
    expect(previewPrFromDirName('ronin-818-slice-1')).toBeNull();
    expect(previewPrFromDirName('app-backoffice')).toBeNull();
    expect(previewPrFromDirName('preview-pr-818-old')).toBeNull();
  });
});

describe('renderPreviewReady', () => {
  it('gives the URL, the commit, every user, and how to take it down', () => {
    const body = renderPreviewReady(
      {
        appName: 'backoffice',
        sha: 'abcdef1234567',
        url: 'https://runner.tail.ts.net:5173',
        users: [{ role: 'Admin', username: 'admin@x.com', password: 'password' }],
      },
      'ronin-agent',
    );
    expect(body).toContain('**https://runner.tail.ts.net:5173**');
    expect(body).toContain('`abcdef1`');
    expect(body).toContain('| Admin | `admin@x.com` | `password` |');
    expect(body).toContain('Desde el tablero se baja antes.');
  });

  it('says when it goes on its own', () => {
    const result = { appName: 'backoffice', sha: 'abcdef1234567', url: 'https://h:20001', users: [] };
    expect(renderPreviewReady(result, 'r', 60)).toContain('se pausa sola en 1 hora, con sus datos)');
    expect(renderPreviewReady(result, 'r', 0)).toContain('se baja sola al mergear o cerrar el pull request)');
  });

  // #678: the address, how long it lives and how to take it down, in one line; no instructions repeated every time.
  it('says what matters in its first line, and nothing that /help already says', () => {
    const result = { appName: 'webapp', sha: 'abcdef1234567', url: 'https://h:20001', users: [{ role: 'admin', username: 'a@x.com', password: 'p' }] };

    const body = renderPreviewReady(result, 'ronin', 60);

    expect(body.split('\n')[0]).toBe(
      '🚀 Preview de `webapp` lista: **https://h:20001** (commit `abcdef1`, solo desde la tailnet; se pausa sola en 1 hora, con sus datos). Desde el tablero se baja antes.',
    );
    expect(body).not.toContain('se suma a lo que piden');
    expect(body.length).toBeLessThan(260);
  });
});

describe('describeTtl', () => {
  it('reads in hours when it can', () => {
    expect(describeTtl(60)).toBe('1 hora');
    expect(describeTtl(120)).toBe('2 horas');
    expect(describeTtl(90)).toBe('90 minutos');
    expect(describeTtl(1)).toBe('1 minuto');
  });
});

describe('renderPreviewReady with prepared data', () => {
  const base = { appName: 'backoffice', sha: 'abcdef1234567', url: 'https://h:1', users: [] };

  it('says no data was prepared when «Cómo probar» asks only for the seed, and how to ask for more', () => {
    // Arrange
    const result = { ...base, data: { preparado: [], noPreparado: [], seedOnly: true } };

    // Act
    const body = renderPreviewReady(result, 'r');

    // Assert
    expect(body).toContain('«Cómo probar» pide solo los seeds base');
    expect(body).toContain('**Ajustar los datos de la preview**');
    expect(body).not.toContain('Ahora preparo los datos');
  });

  it('lists what was prepared and what was not', () => {
    const body = renderPreviewReady(
      {
        ...base,
        data: {
          preparado: ['Cliente Default Dev (/clientes/15) con 30 catálogos, 4 vencidos'],
          noPreparado: ['Un catálogo sin productos: la API no lo permite'],
        },
      },
      'ronin-agent',
    );
    expect(body).toContain('**Datos para probarlo**\n- Cliente Default Dev (/clientes/15) con 30 catálogos, 4 vencidos');
    expect(body).toContain('**Lo que no pude preparar**\n- Un catálogo sin productos: la API no lo permite');
  });

  it('says when nothing was needed, and when the preparation failed', () => {
    expect(renderPreviewReady({ ...base, data: { preparado: [], noPreparado: [] } }, 'r')).toContain('No hizo falta preparar datos');
    expect(renderPreviewReady({ ...base, data: { error: 'timed out' } }, 'r')).toContain('No pude preparar los datos para probar el pull request (timed out)');
  });

  it('lists the seeded records to use when the base seed was enough', () => {
    const body = renderPreviewReady({ ...base, data: { preparado: [], noPreparado: [], base: ['Cliente Ejemplo: 14 catálogos, 3 vencidos'] } }, 'r');
    expect(body).toContain('No hizo falta preparar datos: se prueba con los seeds base.\n\n- Cliente Ejemplo: 14 catálogos, 3 vencidos');
  });

  it('says nothing about data when it was not attempted', () => {
    expect(renderPreviewReady(base, 'r')).not.toMatch(/datos/i);
  });

  // #898, part 5: the URL goes out as soon as the app is up.
  it('says the data comes after when it is still to prepare', () => {
    // Arrange
    const pendingData = async () => undefined;

    // Act
    const fresh = renderPreviewReady({ ...base, pendingData }, 'r');
    const resumed = renderPreviewReady({ ...base, pendingData, data: { preparado: ['Un cliente'], noPreparado: [] } }, 'r');

    // Assert
    expect(fresh).toContain('Ahora preparo los datos para probarlo; mientras tanto se abre con los seeds base.');
    expect(resumed).not.toContain('Ahora preparo los datos');
  });
});

describe('renderPreviewData', () => {
  it('tells the data once prepared, or what was added for the new commits', () => {
    // Arrange
    const data = { preparado: ['3 catálogos vencidos'], noPreparado: [] };

    // Act
    const first = renderPreviewData(data);
    const more = renderPreviewData(data, true);
    const failed = renderPreviewData({ error: 'timed out' });

    // Assert
    expect(first).toBe('📋 Los datos para probar este pull request están listos.\n\n**Datos para probarlo**\n- 3 catálogos vencidos');
    expect(more).toMatch(/^📋 Completé los datos para los commits nuevos\./);
    expect(failed).toMatch(/^⚠️ No pude preparar los datos/);
  });
});

describe('renderDataAdjusted (#1073)', () => {
  it('says what changed and what could not be done, not all the data again', () => {
    const body = renderDataAdjusted({ ajustado: ['Borré a Ana Ejemplo'], preparado: ['Pedido 12, vencido'], noPreparado: ['Un cliente sin email'] });

    expect(body).toContain('- Borré a Ana Ejemplo');
    expect(body).toContain('- Un cliente sin email');
    expect(body).not.toContain('Pedido 12');
  });

  it('says the data stays as it was when it failed, or when nothing changed', () => {
    expect(renderDataAdjusted({ error: 'se acabó el tiempo' })).toBe('⚠️ No pude ajustar los datos de la preview (se acabó el tiempo): quedan los que había.');
    expect(renderDataAdjusted({ ajustado: [], preparado: [], noPreparado: [] })).toBe('No hizo falta cambiar los datos de la preview.');
  });
});

describe('parsePreviewData', () => {
  it('keeps only non-empty strings and tolerates missing fields', () => {
    expect(parsePreviewData('{"preparado": ["a", "", 3, " b "]}')).toEqual({ preparado: ['a', 'b'], noPreparado: [] });
  });

  // #898, part 5: it's the agent's last message, maybe with words or a fence around it.
  it('takes the JSON out of an answer', () => {
    // Arrange
    const answer = 'Listo.\n```json\n{"preparado": ["Un cliente con 3 pedidos"], "noPreparado": []}\n```';

    // Act
    const data = parsePreviewData(answer);

    // Assert
    expect(data).toEqual({ preparado: ['Un cliente con 3 pedidos'], noPreparado: [] });
    expect(() => parsePreviewData('no pude')).toThrow(/no tiene el JSON/);
  });

  it('keeps the seeded records to try the PR with, when the base seed was enough', () => {
    const data = parsePreviewData('{"preparado": [], "noPreparado": [], "usar": ["Cliente Ejemplo: 14 catálogos", ""]}');

    expect(data).toEqual({ preparado: [], noPreparado: [], base: ['Cliente Ejemplo: 14 catálogos'] });
  });
});

describe('resolvePreviewArgs', () => {
  it('uses the only app when nothing is said', () => {
    expect(resolvePreviewArgs(undefined, ['backoffice'], ['backoffice'])).toEqual({ appName: 'backoffice' });
  });

  it('marks the only app as implicit when the PR does not touch it', () => {
    expect(resolvePreviewArgs(undefined, ['webapp'], [])).toEqual({ appName: 'webapp', implicit: true });
    expect(resolvePreviewArgs('un cliente', ['webapp'], [])).toEqual({ appName: 'webapp', instruction: 'un cliente', implicit: true });
  });

  it('stops when the text names a folder the manifest does not declare', () => {
    const resolve = () => resolvePreviewArgs('Levanta backoffice, no webapp', ['webapp'], [], ['api', 'backoffice']);

    expect(resolve).toThrow(/no declara la aplicación «backoffice» \(solo webapp\)/);
    expect(resolve).toThrow(/`\/preview webapp <qué preparar>`/);
  });

  it('lets a declared app named first through, even if the data mentions an undeclared folder', () => {
    expect(resolvePreviewArgs('webapp un ticket creado desde el backoffice', ['webapp'], [], ['backoffice'])).toEqual({
      appName: 'webapp',
      instruction: 'un ticket creado desde el backoffice',
    });
  });

  it('takes the first word as the app only when the manifest has it', () => {
    expect(resolvePreviewArgs('Backoffice', ['backoffice', 'web'])).toEqual({ appName: 'backoffice' });
    expect(resolvePreviewArgs('web un cliente con 40 catálogos', ['backoffice', 'web'])).toEqual({
      appName: 'web',
      instruction: 'un cliente con 40 catálogos',
    });
  });

  it('treats everything as the instruction when the first word is not an app', () => {
    expect(resolvePreviewArgs('un cliente\ncon 40 catálogos', ['backoffice'], ['backoffice'])).toEqual({
      appName: 'backoffice',
      instruction: 'un cliente\ncon 40 catálogos',
    });
  });

  it('asks for the app when there are several and none was named', () => {
    expect(() => resolvePreviewArgs('un cliente', ['backoffice', 'web'])).toThrow(/backoffice, web\) y este pull request no toca/);
    expect(() => resolvePreviewArgs(undefined, ['backoffice', 'web'], ['backoffice', 'web'])).toThrow(/toca backoffice y web/);
  });

  it('uses the only app the PR touches when there are several', () => {
    expect(resolvePreviewArgs(undefined, ['backoffice', 'web'], ['backoffice'])).toEqual({ appName: 'backoffice' });
    expect(resolvePreviewArgs('un cliente', ['backoffice', 'web'], ['backoffice'])).toEqual({ appName: 'backoffice', instruction: 'un cliente' });
    expect(resolvePreviewArgs('web', ['backoffice', 'web'], ['backoffice'])).toEqual({ appName: 'web' });
  });
});

describe('undeclaredAppFolders', () => {
  it('lists the folders next to the declared apps that no app lives in', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'preview-apps-'));
    for (const folder of ['apps/webapp', 'apps/backoffice', 'apps/api', 'packages/ui']) await mkdir(join(dir, folder), { recursive: true });
    await writeFile(join(dir, 'apps/Dockerfile'), '');

    const found = await undeclaredAppFolders(dir, { webapp: { path: './apps/webapp/' } });

    expect(found.sort()).toEqual(['api', 'backoffice']);
  });

  it('finds nothing for an app at the root of the repository', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'preview-apps-'));
    await mkdir(join(dir, 'src'));

    expect(await undeclaredAppFolders(dir, { web: { path: '.' } })).toEqual([]);
  });
});

describe('untouchedAppNote', () => {
  it('says which folder the PR leaves alone and why that app came up', () => {
    const note = untouchedAppNote('webapp', './apps/webapp');

    expect(note).toContain('no cambia `apps/webapp/`');
    expect(note).toContain('levanté `webapp` porque es la única aplicación del ronin.app.json');
    expect(renderPreviewReady({ appName: 'webapp', sha: 'abcdef1234567', url: 'https://h:1', users: [], note }, 'ronin-agent')).toContain(`⚠️ ${note}`);
  });
});

describe('appsTouched', () => {
  const apps = { backoffice: { path: 'apps/backoffice' }, web: { path: './apps/web/' }, root: { path: '.' } };

  it('names the apps with a changed file in their folder, never one at the root', () => {
    expect(appsTouched(apps, ['apps/backoffice/src/a.tsx', 'packages/ui/b.tsx'])).toEqual(['backoffice']);
    expect(appsTouched(apps, ['apps/web/x.ts', 'apps/backoffice/y.ts'])).toEqual(['backoffice', 'web']);
    expect(appsTouched(apps, ['apps/backoffice-old/z.ts', 'README.md'])).toEqual([]);
  });
});

describe('renderPreviewFailed', () => {
  it('puts the first line inline and the log tail in a collapsed block', () => {
    const body = renderPreviewFailed(new Error('"pnpm install" salió con código 1\nERR_PNPM_X\nmore'));
    expect(body).toContain('No pude levantar la aplicación: "pnpm install" salió con código 1');
    expect(body).toContain('<details>');
    expect(body).toContain('ERR_PNPM_X\nmore');
  });

  it('skips the block when there is no detail', () => {
    expect(renderPreviewFailed(new Error('no hay tailscale'))).not.toContain('<details>');
  });

  it('says what ronin tried on the manifest before giving up (#925)', () => {
    const error = Object.assign(new Error('"pnpm build" salió con código 126\nExec format error'), {
      tried: ['Construye con pnpm --filter → siguió fallando: x'],
    });

    const body = renderPreviewFailed(error);

    expect(body).toContain('ronin intentó ajustar cómo levantarla, sin éxito:\n- Construye con pnpm --filter → siguió fallando: x');
    expect(body).toContain('Exec format error');
  });
});

describe('renderPreviewReady after a repair', () => {
  it('says what ronin changed in how the app comes up (#925)', () => {
    const result = { appName: 'web', sha: 'abcdef1234567', url: 'https://runner.tail.ts.net:5173', users: [], learned: 'Construye con pnpm --filter' };

    const body = renderPreviewReady(result, 'ronin-agent');

    expect(body).toContain('🔧 ronin ajustó cómo levantar la aplicación: Construye con pnpm --filter');
  });
});

describe('chooseManifest', () => {
  it("takes the base's manifest unless the PR changes it", () => {
    expect(chooseManifest(false, 'base', 'pr')).toEqual({ raw: 'base', from: 'base' });
    expect(chooseManifest(true, 'base', 'pr')).toEqual({ raw: 'pr', from: 'pr' });
  });

  it('falls back to whichever exists', () => {
    expect(chooseManifest(false, null, 'pr')).toEqual({ raw: 'pr', from: 'pr' });
    expect(chooseManifest(true, 'base', null)).toEqual({ raw: 'base', from: 'base' });
    expect(chooseManifest(false, null, null)).toBeNull();
  });

  it('takes the one ronin keeps whenever it keeps one, over the PR and its base (#925)', () => {
    expect(chooseManifest(false, null, null, 'ronin')).toEqual({ raw: 'ronin', from: 'ronin' });
    expect(chooseManifest(false, 'base', null, 'ronin')).toEqual({ raw: 'ronin', from: 'ronin' });
    expect(chooseManifest(true, 'base', 'pr', 'ronin')).toEqual({ raw: 'ronin', from: 'ronin' });
  });
});
