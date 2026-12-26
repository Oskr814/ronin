import { type } from 'node:os';
import { config } from '@platform/config/config.js';
import type { IssueDraft, ReportPage, ReportPlace } from './types.js';

// ronin's own repository, and the issue as its form makes it
// (.github/ISSUE_TEMPLATE/bug.yml): the same fields, whether it's created
// by the API or the form opens already filled in. A test compares the two.

export const RONIN_REPO = 'Oskr814/ronin';
const NEW_ISSUE = `https://github.com/${RONIN_REPO}/issues/new`;

// tone: keep, the labels of the form.
export const FIELDS = { what: 'Qué pasa', steps: 'Cómo se reproduce', install: 'Dónde corre ronin', version: 'Versión', logs: 'Logs' } as const;
const CAUSE = 'Causa probable (sin confirmar)';
export const INSTALLS = { demo: 'La demo', personal: 'Modo personal', docker: 'Docker, en un servidor', byHand: 'Instalado a mano' } as const;

// Longer, GitHub answers 414 instead of the form. It doesn't say where its limit is.
const URL_MAX = 7000;

export const PAGES: Record<ReportPage, string> = {
  today: 'Hoy',
  item: 'Página de un issue o pull request',
  requests: 'Pedidos',
  meetings: 'Reuniones',
  deploys: 'Despliegues',
  metrics: 'Métricas',
  explorations: 'Exploraciones',
  settings: 'Ajustes',
  project: 'Proyecto',
};

// The real GitHub: the demo's is a simulator, whose accounts aren't GitHub's.
export const onGithub = (): boolean => new URL(config.githubApiUrl).hostname === 'api.github.com';

export function installOf(): string {
  if (!onGithub()) return INSTALLS.demo;
  if (config.mode === 'personal') return INSTALLS.personal;

  // Only the image says where the agents' users go.
  return config.agentUidBase != null && Number.isFinite(config.agentUidBase) ? INSTALLS.docker : INSTALLS.byHand;
}

export const versionOf = ({ page, browser }: ReportPlace): string => `${config.version ?? 'Sin versión publicada'}, ${type()}. ${PAGES[page]}, en ${browser}`;

// A fence longer than any in the logs, so they can't close it.
function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);

  return `${fence}text\n${text}\n${fence}`;
}

// The body GitHub makes of the form, with the cause after the steps.
export function issueBody(draft: IssueDraft, place: ReportPlace): string {
  const section = (title: string, text: string) => `### ${title}\n\n${text}`;

  return [
    section(FIELDS.what, draft.what),
    section(FIELDS.steps, draft.steps),
    ...(draft.cause ? [section(CAUSE, draft.cause)] : []),
    section(FIELDS.install, installOf()),
    section(FIELDS.version, versionOf(place)),
    section(FIELDS.logs, draft.logs ? fenced(draft.logs) : '_No response_'),
  ].join('\n\n');
}

// The form, filled in: the cause goes under what happens. `left`: what
// didn't fit in the address, for the person to paste there.
export function formUrl(draft: IssueDraft, place: ReportPlace): { url: string; left: Array<'logs' | 'cause'> } {
  const build = (parts: { cause: boolean; logs: boolean }) =>
    `${NEW_ISSUE}?${new URLSearchParams({
      template: 'bug.yml',
      title: draft.title,
      what: parts.cause && draft.cause ? `${draft.what}\n\n**${CAUSE}:** ${draft.cause}` : draft.what,
      steps: draft.steps,
      install: installOf(),
      version: versionOf(place),
      ...(parts.logs && draft.logs ? { logs: draft.logs } : {}),
    })}`;

  const whole = build({ cause: true, logs: true });
  if (whole.length <= URL_MAX) return { url: whole, left: [] };
  const noLogs = build({ cause: true, logs: false });
  if (draft.logs && noLogs.length <= URL_MAX) return { url: noLogs, left: ['logs'] };

  return { url: build({ cause: false, logs: false }), left: [...(draft.cause ? (['cause'] as const) : []), ...(draft.logs ? (['logs'] as const) : [])] };
}
