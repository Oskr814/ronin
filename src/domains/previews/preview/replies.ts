import { normalize } from 'node:path';
import { APP_MANIFEST_FILE } from '@domains/runtime/manifest.js';
import { personal } from './publish.js';
import type { AdjustedData, PreviewCheck, PreviewData, PreviewResult, PreviewState, PreviewUpdate } from '../types.js';

export function describeTtl(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? '1 hora' : `${minutes / 60} horas`;
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}

// A preview paused (#898, part 4): its data stays, and it comes back at
// the PR's head.
export function renderPreviewPaused(why: 'ttl' | 'limit', ttlMinutes: number): string {
  const reason = why === 'ttl' ? `llevaba ${describeTtl(ttlMinutes)} arriba` : 'otra preview necesitaba su lugar';
  return `⏸️ Pausé la preview de este pull request: ${reason}. Sus datos se guardan; vuelve con \`/preview\` o desde el tablero, en el último commit.`;
}

export function renderPreviewStarting(sha: string): string {
  return `⏳ Levantando la aplicación con el código de \`${sha.slice(0, 7)}\` (dependencias, base y seeds). Te aviso aquí cuando esté.`;
}

// The data, once prepared after the URL went out (#898, part 5). `more`:
// on top of the data a resumed preview already had.
export function renderPreviewData(data: PreviewData, more = false): string {
  const lead =
    'error' in data ? [] : [more ? '📋 Completé los datos para los commits nuevos.' : '📋 Los datos para probar este pull request están listos.', ''];
  return [...lead, ...renderData(data)].join('\n').trim();
}

// What was asked of the data of a preview up (#1073): what changed, not
// all of it again.
export function renderDataAdjusted(data: AdjustedData): string {
  if ('error' in data) return `⚠️ No pude ajustar los datos de la preview (${data.error}): quedan los que había.`;

  const lines = [
    ...(data.ajustado.length > 0 ? ['📋 Ajusté los datos de la preview, sin volver a levantarla:', '', ...data.ajustado.map((l) => `- ${l}`), ''] : []),
    ...(data.noPreparado.length > 0 ? ['**Lo que no pude preparar**', ...data.noPreparado.map((l) => `- ${l}`)] : []),
  ];

  return lines.length > 0 ? lines.join('\n').trim() : 'No hizo falta cambiar los datos de la preview.';
}

// Asked again while it's up on the same commit (#1073).
export function renderPreviewAlreadyUp(state: Pick<PreviewState, 'url' | 'sha'>): string {
  return `La preview ya está arriba en el último commit (\`${state.sha.slice(0, 7)}\`): **${state.url}**. Para cambiar sus datos, está **Ajustar los datos de la preview**, en Acciones; para empezar con una base nueva, **Levantar de cero la preview**.`;
}

const SEED_ONLY =
  'No preparé datos: «Cómo probar» pide solo los seeds base, así que se prueba con los usuarios del seed. Si hace falta algo más, pídelo en el chat de la preview o con **Ajustar los datos de la preview**, en Acciones.';

function renderData(data: PreviewData | undefined): string[] {
  if (!data) return [];
  if ('error' in data) return [`⚠️ No pude preparar los datos para probar el pull request (${data.error}): la aplicación tiene solo los seeds base.`, ''];
  if (data.seedOnly) return [SEED_ONLY, ''];
  if (data.preparado.length === 0 && data.noPreparado.length === 0) {
    const base = data.base ?? [];
    return ['No hizo falta preparar datos: se prueba con los seeds base.', ...(base.length > 0 ? ['', ...base.map((l) => `- ${l}`)] : []), ''];
  }
  return [
    ...(data.preparado.length > 0 ? ['**Datos para probarlo**', ...data.preparado.map((l) => `- ${l}`), ''] : []),
    ...(data.noPreparado.length > 0 ? ['**Lo que no pude preparar**', ...data.noPreparado.map((l) => `- ${l}`), ''] : []),
  ];
}

// The manifest's only app came up, but the PR changes nothing in its folder:
// a backend-only change shown through it is fine, a change to an app the
// manifest doesn't declare isn't, and only the person can tell.
export function untouchedAppNote(appName: string, path: string): string {
  const folder = normalize(path)
    .replace(/^\.\/?/, '')
    .replace(/\/+$/, '');
  return `Este pull request no cambia \`${folder}/\`: levanté \`${appName}\` porque es la única aplicación del ${APP_MANIFEST_FILE}. Si el cambio es de otra aplicación, hay que declararla en el manifiesto.`;
}

// What the check found and ronin couldn't fix.
export function renderCheck(check: PreviewCheck): string[] {
  return [
    '⚠️ La aplicación levantó, pero al comprobarla algo no funcionó:',
    '',
    ...check.problems.map((line) => `- ${line}`),
    ...(check.diagnosis ? ['', `No es por cómo se levanta: ${check.diagnosis}`] : []),
    ...(check.tried?.length ? ['', 'ronin intentó ajustar cómo levantarla, sin éxito:', ...check.tried.map((t) => `- ${t.slice(0, 400)}`)] : []),
  ];
}

// What's seen when it's up (#678): the address and how long it lives in
// one line, what was prepared and the users to enter with. How to take it
// down, update it or ask for more data is in the docs, not here
// every time.
export function renderPreviewReady(result: PreviewResult, login: string, ttlMinutes = 0): string {
  const lifetime = ttlMinutes > 0 ? `se pausa sola en ${describeTtl(ttlMinutes)}, con sus datos` : 'se baja sola al mergear o cerrar el pull request';
  const where = personal() ? 'se abre en este equipo' : 'solo desde la tailnet';
  const stop = personal() ? '' : ' Desde el tablero se baja antes.';
  const users = result.users.map((u) => `| ${u.role} | \`${u.username}\` | \`${u.password}\` |`);
  return [
    `🚀 Preview de \`${result.appName}\` lista: **${result.url}** (commit \`${result.sha.slice(0, 7)}\`, ${where}; ${lifetime}).${stop}`,
    '',
    ...(result.learned ? [`🔧 ronin ajustó cómo levantar la aplicación: ${result.learned}`, ''] : []),
    ...(result.check ? [...renderCheck(result.check), ''] : []),
    ...(result.note ? [`⚠️ ${result.note}`, ''] : []),
    ...renderData(result.data),
    ...(!result.data && result.pendingData
      ? ['⏳ Ahora preparo los datos para probarlo; mientras tanto se abre con los seeds base. Te aviso aquí cuando estén.', '']
      : []),
    ...(users.length ? ['| Rol | Usuario | Contraseña |', '|---|---|---|', ...users] : []),
  ]
    .join('\n')
    .trim();
}

// What following the PR says, if anything: a commit the dev servers took on
// their own, with nothing to run again nor data to add, says nothing.
export function renderPreviewUpdated(update: Exclude<PreviewUpdate, { kind: 'current' }>): string | null {
  const commits = `\`${update.from.slice(0, 7)}\` → \`${update.sha.slice(0, 7)}\``;
  if (update.kind === 'held') {
    return [
      `⚠️ La preview no siguió al commit nuevo (${commits}) porque ${update.reason}. Sigue arriba en la misma URL y con sus datos.`,
      '',
      'Para dejarla al día, se puede levantar de cero desde Acciones, con una base y datos nuevos.',
    ].join('\n');
  }
  if (update.rerun.length === 0 && !update.data && !update.dataKept) return null;

  const rerun = update.rerun.length > 0 ? ` Volví a correr: ${update.rerun.map((s) => `*${s}*`).join(', ')}.` : '';
  return [
    `🔄 La preview siguió al commit nuevo (${commits}), en la misma URL y con los mismos datos.${rerun}`,
    ...(update.dataKept ? ['', `Los datos que ya había siguen sirviendo: ${update.dataKept}`] : []),
    ...(update.data ? ['', ...renderData(update.data)] : []),
  ]
    .join('\n')
    .trim();
}

export function renderPreviewUpdateFailed(error: Error): string {
  return renderPreviewFailed(error).replace('❌ No pude levantar la aplicación:', '❌ No pude actualizar la preview con el commit nuevo, y quedó abajo:');
}

export function renderPreviewVarsFailed(error: Error): string {
  return renderPreviewFailed(error).replace('❌ No pude levantar la aplicación:', '❌ No pude reiniciar la preview con sus variables nuevas:');
}

// The variables the failure says the app lacks (#1162), by name: the
// tablero reads them back, to ask for them next to it.
const MISSING = 'Faltan variables de entorno:';

export function missingVarsIn(text: string): string[] {
  const line = text.split('\n').find((l) => l.startsWith(MISSING));

  return line ? [...line.matchAll(/`([A-Za-z0-9_]+)`/g)].map((match) => match[1]!) : [];
}

export function renderPreviewFailed(error: Error): string {
  const [first, ...rest] = error.message.split('\n');
  const detail = rest.join('\n').trim();
  // What ronin's agent tried on the manifest first (repair.ts).
  const { tried, missing } = error as { tried?: unknown; missing?: unknown };
  return [
    `❌ No pude levantar la aplicación: ${first.slice(0, 300)}`,
    ...(Array.isArray(missing) && missing.length
      ? ['', `${MISSING} ${missing.map((name) => `\`${String(name)}\``).join(', ')}. Se definen en el tablero, al levantar la preview; nunca en un comentario.`]
      : []),
    ...(Array.isArray(tried) && tried.length
      ? ['', 'ronin intentó ajustar cómo levantarla, sin éxito:', ...tried.map((t: unknown) => `- ${String(t).slice(0, 400)}`)]
      : []),
    ...(detail ? ['', '<details><summary>Últimas líneas del log</summary>', '', '```', detail.slice(-3000), '```', '</details>'] : []),
  ].join('\n');
}
