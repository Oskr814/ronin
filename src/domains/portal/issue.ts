import { readFile } from 'node:fs/promises';
import { sql } from 'kysely';
import { extname } from 'node:path';
import { EVIDENCE_BRANCH, evidenceUrl, publishEvidence } from '@domains/runtime/evidence-store.js';
import { repoTracker, type RepoTracker } from '@domains/model/tracker-work.js';
import { log } from '@platform/logger.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getUser } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import { interviewRecord } from './interview.js';
import { sendPortalMails, teamMail } from './notify.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import {
  addEvent,
  getRequest,
  hasIssue,
  patchOf,
  proposalRounds,
  prototypePatchPath,
  requestImagePath,
  RONINS,
  shownPrototype,
  updateRequest,
  type PortalRequest,
  type RequestWork,
} from './requests.js';
import { closeRequestWork, createRequestWork } from './tracker.js';

// The issue a portal request (#114) becomes in its product repo (the model
// knows it's a request's by its work, #970): what the person asked, the conversation, the prototype and
// its diff if there was one.
//   - Approved, or a reported error's small fix (#137): delegated to ronin
//     in the model (#838), which takes it like any work handed to it
//     (discoverDelegatedIssues → 'fix-issue') and opens the PR, starting from the prototype's or the
//     reproduction's diff; follow.ts takes it from there.
//   - Too big, its prototype turned down or impossible to make, or a
//     reported error once ronin tried to reproduce it (#137): for the dev
//     team, assigned to no one; follow.ts tells the person when it closes.

// In the issue's body, so a worker that died between creating the issue
// and noting it finds it instead of opening another.
export const issueMarker = (n: number) => `<!-- ronin:portal P-${n} -->`;

// GitHub caps an issue's body at 65 536 characters; the rest of it takes a
// few thousand at most.
const MAX_PATCH = 40_000;

// Who said it, in the conversation the issue carries: the portal, the person, or
// someone of the team writing to the person from the tablero (#353).
const speaker = (m: PortalRequest['messages'][number], who: string) =>
  m.from === 'ronin' ? 'Portal' : m.from === 'team' ? `Equipo → persona (${m.by})` : m.to === 'team' ? `${who} → equipo` : who;

// What a person wrote, quoted and without pinging anyone.
const quote = (text: string) =>
  text
    .trim()
    .replace(/@/g, '@​')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

export interface IssueShot {
  url: string;
  caption: string;
}

// The fast prototype's page (#1467), on the evidence branch.
export interface PublishedPage {
  url: string;
  sha: string;
  path: string;
}

export type IssueShots = { prototype: IssueShot[]; attached: IssueShot[]; reproduction?: IssueShot[] };

// Why the team has it, in a line.
function teamReason(request: PortalRequest): string {
  if (request.decision?.kind === 'rejected') return 'La persona vio el prototipo y no lo aprobó (lo que dijo está en la conversación).';
  return request.verdict?.reason ?? 'Es más grande que un ajuste del portal.';
}

// How the issue shows an image and a section folded away: GitHub's HTML,
// or plain Markdown for a tracker that doesn't take HTML (Linear, #501 B7d).
export interface IssueMarkup {
  image(s: IssueShot): string;
  fold(summary: string, body: string): string;
}

export const GITHUB_MARKUP: IssueMarkup = {
  image: (s) => `<img src="${s.url}" alt="${s.caption.replace(/"/g, "'")}" width="720">`,
  fold: (summary, body) => `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`,
};

export const MARKDOWN_MARKUP: IssueMarkup = {
  image: (s) => `![${s.caption.replace(/[[\]]/g, '')}](${s.url})`,
  fold: (summary, body) => `**${summary}**\n\n${body}`,
};

const fencedOutput = (label: string, output: string, m: IssueMarkup) => m.fold(label, `\`\`\`\n${output.replace(/```/g, "'''")}\n\`\`\``);

// A table cell of what a person wrote: one line, no pipes, no pings.
const cell = (text: string) =>
  text
    .replace(/@/g, '@​')
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');
const bullet = (text: string) => text.replace(/@/g, '@​').replace(/\s*\n\s*/g, ' ');

// The interview of a big request (#225): what the person decided, as the
// summary they confirmed (or the last one ronin showed them), what stays
// out, what the team decides, and the questions and answers as they were.
export function interviewSection(request: PortalRequest, m: IssueMarkup = GITHUB_MARKUP): string {
  const record = interviewRecord(request);
  if (!record) return '';
  if (record.ended === 'skipped' && !record.rounds.length)
    return '## Lo que definió la persona\n\nEl portal le dejó preguntas, pero la persona prefirió enviarlo sin responderlas.';
  const rounds = record.rounds.length;
  const intro =
    record.ended === 'confirmed'
      ? `El portal le hizo ${rounds === 1 ? 'una ronda' : `${rounds} rondas`} de preguntas y la persona confirmó este resumen antes de enviarlo.`
      : record.understood
        ? `El portal le hizo ${rounds === 1 ? 'una ronda' : `${rounds} rondas`} de preguntas. La persona **no confirmó** este resumen: lo envió sin confirmarlo.`
        : `El portal le hizo ${rounds === 1 ? 'una ronda' : `${rounds} rondas`} de preguntas; estas son sus respuestas.`;
  const u = record.understood;
  const table = u
    ? ['| Tema | Decisión |', '|---|---|', ...u.decisions.map((d) => `| ${cell(d.topic)} | ${cell(d.decision)} |`)].join('\n')
    : [
        '| Pregunta | Respuesta |',
        '|---|---|',
        ...record.rounds.flat().map((a) => `| ${cell(a.question)} | ${a.unsure ? '_Sin decidir: lo decide el equipo._' : cell(a.answer)} |`),
      ].join('\n');
  const raw = record.rounds
    .map(
      (answers, i) =>
        `${rounds > 1 ? `**Ronda ${i + 1}**\n\n` : ''}${answers.map((a) => `- ${bullet(a.question)} → ${a.unsure ? '_No sé, que lo decida el equipo_' : bullet(a.answer)}`).join('\n')}`,
    )
    .join('\n\n');
  return [
    '## Lo que definió la persona',
    intro,
    table,
    u?.out.length ? `**Queda fuera:** ${u.out.map(bullet).join('; ')}.` : '',
    u?.team.length ? `**Para decidir el equipo:** ${u.team.map(bullet).join('; ')}.` : '',
    u ? m.fold('Las preguntas y respuestas tal cual', raw) : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

// A reported error's last try at reproducing it: what ronin did, the test
// and the images. A test that never failed goes as what was tried, never as
// proof of the error.
export function reproductionSection(request: PortalRequest, shots: IssueShot[], image: (s: IssueShot) => string, m: IssueMarkup = GITHUB_MARKUP): string {
  const bug = request.bug;
  const last = bug?.reproductions.at(-1);
  if (!bug || !last) return bug?.steps ? `## Cómo reproducirlo (según el reporte)\n\n${bug.steps}` : '';
  const tries = bug.reproductions.length;
  const t = last.test;
  const test = !t
    ? 'No se escribió un test.'
    : [
        `${t.red ? '**El test que falla**' : '**El test que se intentó**'} (${t.kind === 'e2e' ? 'e2e' : 'directo en la capa del error'}): \`${t.name}\`${t.file ? ` en \`${t.file}\`` : ''}.`,
        t.red
          ? `Rojo en la rama base${t.green ? '; en verde con el arreglo de prueba.' : '.'}`
          : 'No falla con datos de prueba: no prueba el error, va como lo que se intentó.',
        t.command ? `Se corre con \`${t.command}\`.` : '',
        t.redOutput ? fencedOutput(t.red ? 'Salida en rojo' : 'Salida', t.redOutput, m) : '',
        t.green && t.greenOutput ? fencedOutput('Salida en verde, con el arreglo', t.greenOutput, m) : '',
      ]
        .filter(Boolean)
        .join('\n\n');
  return [
    `## Reproducción${tries > 1 ? ` (intento ${tries})` : ''}`,
    last.reproduced
      ? '**Reproducido** en una copia de la aplicación con datos de prueba.'
      : '**No se pudo reproducir** con datos de prueba: puede depender de datos reales.',
    bug.steps ? `**Lo que se entendió del reporte:**\n\n${bug.steps}` : '',
    last.steps.length ? `**Los pasos:**\n\n${last.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}` : '',
    last.summary ? `**${last.reproduced ? 'Causa' : 'Lo que se sospecha'}:**\n\n${last.summary}` : '',
    last.fix === 'big' && last.reason ? `**Por qué el arreglo no es pequeño:** ${last.reason}` : '',
    test,
    shots.length ? shots.map((s) => `**${s.caption}**\n\n${image(s)}`).join('\n\n') : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

// What the dev answered and noted approving it (#413), for ronin to
// follow: it decides over the draft.
function devAnswersSection(request: PortalRequest): string {
  const d = request.devDecision;
  if (!d?.answers?.length && !d?.note) return '';
  return [
    '## Lo que decidió el equipo',
    d.answers?.length
      ? `Al aprobarlo, ${d.by} respondió lo que quedaba para decidir. Hacerlo así: si algo no coincide con el borrador o su diff, manda esta respuesta.`
      : '',
    d.answers?.length ? d.answers.map((a) => `- **${a.question}**\n  ${a.answer.replace(/\n+/g, ' ')}`).join('\n') : '',
    d.note
      ? `${d.answers?.length ? 'Y agregó' : `Al aprobarlo, ${d.by} agregó`} (si algo no coincide con el borrador o su diff, manda esto):\n\n${d.note
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function portalIssueBody(
  request: PortalRequest,
  user: PortalUser | undefined,
  shots: IssueShots,
  patch: string | undefined,
  patchFile: string | undefined,
  appName?: string,
  m: IssueMarkup = GITHUB_MARKUP,
  page: PublishedPage | null = null,
): string {
  if (request.status === 'fixing') return fixIssueBody(request, user, shots, patch, patchFile, appName, m);
  const approved = request.status === 'approved';
  const v = request.verdict;
  // The last proposal in words only (#409): no prototype of it.
  const worded = v?.prototype === false;
  const last = shownPrototype(request);
  const rounds = request.prototypes?.length ?? 0;
  const adjusted = proposalRounds(request) - 1;
  const who = user?.name ?? 'una persona';
  const conversation = request.messages
    .filter((m) => m.text && !m.captions)
    .map((m) => `**${speaker(m, who)}:**\n${m.from === 'ronin' ? m.text : quote(m.text)}`)
    .join('\n\n');
  const image = m.image;
  const truncated = patch !== undefined && patch.length > MAX_PATCH;
  const where = `Pedido **P-${request.number}** del portal de pedidos, de ${who}, en **${appName ?? request.app}** (\`${request.app}\`).`;
  const bug = request.bug;
  const repro = bug?.reproductions.at(-1);
  const diffOf = bug
    ? repro?.fix === 'small'
      ? 'la reproducción (el test y el arreglo de prueba)'
      : 'la reproducción (el test)'
    : approved
      ? 'prototipo aprobado'
      : 'último prototipo';
  const diff = patch
    ? `${m.fold(`Diff de${bug ? ' ' : 'l '}${diffOf}`, `\`\`\`diff\n${truncated ? `${patch.slice(0, MAX_PATCH)}\n… (recortado)` : patch}\n\`\`\``)}${truncated && patchFile ? `\n\nEl diff completo está en el runner: \`${patchFile}\`.` : ''}`
    : '';
  return [
    issueMarker(request.number),
    approved
      ? `${where} Aprobó ${worded ? 'la propuesta, sin prototipo' : 'el prototipo'}${adjusted > 0 ? ` (después de ${adjusted} ${adjusted === 1 ? 'ajuste' : 'ajustes'})` : ''}: este issue es para hacer ese cambio tal como ${worded ? 'se le describió' : 'lo vio'}.`
      : `${where} ${bug ? 'Es un **reporte de error**, para' : 'Es para'} el equipo de desarrollo: ${teamReason(request)}`,
    approved ? '## El cambio aprobado' : bug ? '## Lo que reporta' : '## Lo que pide',
    approved ? (v?.proposal ?? request.title) : `${request.title}${v?.proposal ? `\n\nLo que se le propuso: ${v.proposal}` : ''}`,
    approved ? '' : interviewSection(request, m),
    devAnswersSection(request),
    shots.prototype.length
      ? `## ${approved ? 'El prototipo' : `El último prototipo que vio${rounds > 1 ? ` (de ${rounds})` : ''}`}\n\n${shots.prototype.map((s) => `**${s.caption}**\n\n${image(s)}`).join('\n\n')}`
      : '',
    page
      ? `## ${approved ? 'El prototipo' : 'El último prototipo que vio'}\n\nEs una página en HTML y CSS, con cómo se tiene que ver: [prototipo.html](${page.url}). También se lee con \`git fetch origin ${EVIDENCE_BRANCH} && git show ${page.sha}:${page.path}\`.`
      : '',
    bug ? reproductionSection(request, shots.reproduction ?? [], image, m) : '',
    approved ? '## Para implementarlo' : '## Lo que se encontró',
    approved && worded
      ? 'No hubo prototipo: la persona aprobó la propuesta en palabras. Hacer el cambio que describe, guiándose por el análisis de abajo, con sus tests, sin ampliar el alcance: lo que no esté en la propuesta queda para otro issue.'
      : '',
    approved && last?.html
      ? 'La persona aprobó un prototipo en HTML y CSS, que no toca el código. Hacer que la pantalla quede como la muestra, con los componentes de la aplicación y sus tests, sin ampliar el alcance: lo que no esté en el prototipo queda para otro issue.'
      : '',
    approved && !worded && !last?.html
      ? 'Partir del diff del prototipo: es el cambio que la persona vio y aprobó. Completar lo que un borrador deja fuera (tests, tipos, otros tamaños de pantalla que ya muestra el prototipo) sin ampliar el alcance: lo que no esté en el prototipo queda para otro issue.'
      : '',
    v?.summary ? `**Análisis del pedido:**\n\n${v.summary}` : '',
    last?.summary ? `**Lo que cambia el prototipo:**\n\n${last.summary}` : '',
    approved && !patch && !worded && !last?.html ? 'El prototipo no dejó diff: el después es una maqueta. Hacer el cambio que muestran las imágenes.' : diff,
    m.fold('La conversación en el portal', `${conversation}${shots.attached.length ? `\n\n${shots.attached.map(image).join('\n')}` : ''}`),
    approved
      ? ''
      : '_Cuando se cierre este issue, le llega un aviso a la persona por correo: como completado, que quedó resuelto; como no planeado, que el equipo decidió no hacerlo por ahora._',
  ]
    .filter(Boolean)
    .join('\n\n');
}

const MAX_FIX_PATCH = MAX_PATCH;

// A reported error ronin reproduced and fixed in a draft (#137): the issue
// is for making that fix, from the test and the diff.
function fixIssueBody(
  request: PortalRequest,
  user: PortalUser | undefined,
  shots: IssueShots,
  patch: string | undefined,
  patchFile: string | undefined,
  appName: string | undefined,
  m: IssueMarkup,
): string {
  const who = user?.name ?? 'una persona';
  const conversation = request.messages
    .filter((m) => m.text && !m.captions)
    .map((m) => `**${speaker(m, who)}:**\n${m.from === 'ronin' ? m.text : quote(m.text)}`)
    .join('\n\n');
  const image = m.image;
  const truncated = patch !== undefined && patch.length > MAX_FIX_PATCH;
  const where = `Pedido **P-${request.number}** del portal de pedidos, de ${who}, en **${appName ?? request.app}** (\`${request.app}\`).`;
  return [
    issueMarker(request.number),
    `${where} Es un **reporte de error**: se reprodujo con un test que falla y el arreglo es pequeño. Este issue es para hacer ese arreglo.`,
    '## Lo que reporta',
    request.title,
    reproductionSection(request, shots.reproduction ?? [], image, m),
    devAnswersSection(request),
    '## Para implementarlo',
    'Partir del diff de la reproducción: el test ya está y el arreglo de prueba lo pasa a verde. Completar lo que un borrador deja fuera (el mismo error en otros lugares, los tests de alrededor) sin ampliar el alcance: lo que no sea este error queda para otro issue.',
    request.verdict?.summary ? `**Análisis del reporte:**\n\n${request.verdict.summary}` : '',
    patch
      ? `${m.fold('Diff de la reproducción (el test y el arreglo de prueba)', `\`\`\`diff\n${truncated ? `${patch.slice(0, MAX_FIX_PATCH)}\n… (recortado)` : patch}\n\`\`\``)}${truncated && patchFile ? `\n\nEl diff completo está en el runner: \`${patchFile}\`.` : ''}`
      : '',
    m.fold('La conversación en el portal', `${conversation}${shots.attached.length ? `\n\n${shots.attached.map(image).join('\n')}` : ''}`),
  ]
    .filter(Boolean)
    .join('\n\n');
}

// The last prototype's images (none when the last proposal was in words
// only, #409) and the person's own, where the team sees them: on the
// evidence branch (the product repo is private: only the team sees them),
// or uploaded to the tracker when it keeps images of its own (Linear, #501
// B7d). Named like an exploration finding's, so the 'fix-issue' run shows
// the afters in the PR and leaves the befores out: the person's images are
// befores too.
async function publishShots(request: PortalRequest, tracker?: IssuesIntegration): Promise<IssueShots> {
  const last = shownPrototype(request);
  const shown = last ? request.messages.find((m) => m.id === last.messageId) : undefined;
  const repro = request.bug?.reproductions.at(-1);
  const reproduced = repro ? request.messages.find((m) => m.id === repro.messageId) : undefined;
  const items: Array<{ kind: 'prototype' | 'attached' | 'reproduction'; file: string; caption: string; name: string }> = [];
  const count = { antes: 0, despues: 0 };
  const named = (file: string, kind: 'antes' | 'despues') => `${kind}-${++count[kind]}${extname(file)}`;
  shown?.images.forEach((file, i) =>
    items.push({ kind: 'prototype', file, caption: shown.captions?.[i] ?? 'Prototipo', name: named(file, /-despues-/.test(file) ? 'despues' : 'antes') }),
  );
  // The error is a before; the fix, an after.
  reproduced?.images.forEach((file, i) =>
    items.push({
      kind: 'reproduction',
      file,
      caption: reproduced.captions?.[i] ?? 'Reproducción',
      name: named(file, /-arreglo-/.test(file) ? 'despues' : 'antes'),
    }),
  );
  for (const m of request.messages) {
    if (m.from === 'person')
      m.images.forEach((file) => items.push({ kind: 'attached', file, caption: 'Captura que adjuntó la persona', name: named(file, 'antes') }));
  }
  const result: Required<IssueShots> = { prototype: [], attached: [], reproduction: [] };
  if (!items.length) return result;

  if (tracker?.uploadImage) {
    for (const item of items) {
      const data = await readFile(requestImagePath(request.number, item.file));
      const url = await tracker.uploadImage({
        name: `P-${request.number}-${item.name}`,
        contentType: IMAGE_TYPES[extname(item.file).slice(1).toLowerCase()] ?? 'application/octet-stream',
        data,
      });
      result[item.kind].push({ url, caption: item.caption });
    }
    return result;
  }

  const prefix = `portal/P-${request.number}-${Date.now()}`;
  const files = items.map((item) => ({ src: requestImagePath(request.number, item.file), path: `${prefix}/${item.name}` }));
  const sha = await publishEvidence(activeRepo().productRepoPath, files, `pedido P-${request.number} del portal`);
  items.forEach((item, i) => result[item.kind].push({ url: evidenceUrl(sha, files[i].path), caption: item.caption }));
  return result;
}

// In the repo whatever the tracker: whoever makes the change reads it from there.
async function publishPage(request: PortalRequest): Promise<PublishedPage | null> {
  const html = shownPrototype(request)?.html;
  if (!html) return null;

  const path = `portal/P-${request.number}-${Date.now()}/prototipo.html`;
  const sha = await publishEvidence(
    activeRepo().productRepoPath,
    [{ src: prototypePatchPath(request.number, html), path }],
    `pedido P-${request.number}: el prototipo`,
  );

  return { url: evidenceUrl(sha, path), sha, path };
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export const cancelComment = (n: number) => `La persona canceló el pedido P-${n} desde el portal de pedidos.`;

// Whether a request still needs its issue: ronin's, or the team's.
export const needsIssue = (r: PortalRequest) => (RONINS.includes(r.status) || r.status === 'big') && !hasIssue(r);

// Its body: what the issue says, with the images where the team sees them:
// GitHub's HTML, or plain Markdown for a tracker that doesn't take it.
async function issueBody(request: PortalRequest, tracker: RepoTracker): Promise<string> {
  const user = await getUser(request.userId);
  const file = patchOf(request);
  const patch = file ? await readFile(prototypePatchPath(request.number, file), 'utf8').catch(() => undefined) : undefined;
  const github = tracker.integration === 'github';
  return portalIssueBody(
    request,
    user,
    await publishShots(request, github ? undefined : tracker.issues),
    patch?.trim(),
    file ? prototypePatchPath(request.number, file) : undefined,
    activeRepo().portal?.apps[request.app]?.name,
    github ? GITHUB_MARKUP : MARKDOWN_MARKUP,
    await publishPage(request),
  );
}

// The number of a GitHub issue, from its ref in the model (owner/name#12).
const githubNumber = (work: RequestWork) => Number(work.ref.id.split('#').pop());

// Inside withActiveRepo. The request's issue is a work of the model (#838),
// in the tracker of the repo's workspace, whichever it is: created once per
// request (createTrackerWork's key) and delegated when it's ronin's. The
// body is written only the first time: a worker that died after creating
// it finds it by its key, and the images aren't uploaded again. On GitHub
// the request keeps its issue's number too, which the tablero links. The
// team hears about theirs here, with the link; the person already heard
// when it was handed over.
export async function openPortalIssue(n: number): Promise<void> {
  const request = await getRequest(n);
  if (!request || !needsIssue(request)) return;
  const tracker = await repoTracker(request.repo);
  if (!tracker) throw new Error(`${request.repo} no tiene una integración de issues: se elige en Ajustes → Workspaces`);

  const approved = RONINS.includes(request.status);
  const existing = await tracker.db
    .selectFrom('works')
    .select('id')
    .where('origin', '=', 'request')
    .where(sql<boolean>`options @> ${JSON.stringify({ portal: n })}::jsonb`)
    .executeTakeFirst();
  const body = existing ? '' : await issueBody(request, tracker);
  const work = await createRequestWork(tracker, request, body, approved);
  const github = tracker.integration === 'github';
  const updated = await updateRequest(n, (r) => {
    r.work = work;
    if (github) r.issue = { number: githubNumber(work), url: work.url };
    addEvent(r, github ? { kind: 'issue', number: githubNumber(work), team: !approved } : { kind: 'work', key: work.key, team: !approved });
    delete r.worker;
    return r;
  });
  if (updated.status === 'cancelled') {
    await closeRequestWork(work, 'discarded', cancelComment(n), null);
    return;
  }
  log.info(`portal: el pedido P-${n} ${approved ? (request.status === 'fixing' ? 'con su arreglo' : 'aprobado') : 'para el equipo'} es ${work.key}`);
  if (!approved && !existing) await sendPortalMails(updated, [await teamMail(updated, await getUser(updated.userId))]);
}
