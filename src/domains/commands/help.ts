// Deterministic, no-LLM handling for `@<login> /help` and for a command that
// is misspelled or used in the wrong place — see mentions.ts's
// handleMetaCommands, which intercepts these before any flow that would
// spend a `claude -p` run on them. Pure: no I/O, so every rule here is
// directly unit-testable.
import { HELP_FOOTER_MARKER } from '@platform/github/pr-body.js';
import type { CommandContext } from './types.js';

interface CommandSpec {
  name: string;
  scopes: CommandContext[];
  usage: string;
  summary: string;
  // Checked against whatever follows the command token (e.g. " backoffice
  // revisá el checkout" for "/spike backoffice revisá el checkout", or ""
  // for a bare "/spike"). Omitted for a command with no required
  // arguments — fix-comments and help both take none.
  validateArgs?: (rest: string) => boolean;
  // Other spellings people reach for that mean the same command
  // ("/preview-stop" for "/preview stop"). Not listed in the table.
  aliases?: string[];
}

// /spike's one required argument — mirrors mentions.ts's SPIKE_COMMAND_RE,
// which is the actual parser; this only needs to know "is there something
// here at all" so a bare "/spike" gets a usage reply instead of silently
// going nowhere (see spike.ts: a candidate with no app_name has nothing
// actionable to build a task from, so it's dropped without a trace once it
// gets that far — this check exists to answer before it gets that far).
const SPIKE_HAS_APP_NAME_RE = /^\s+\S/;

export const COMMANDS_DOCS_URL = 'https://oskr814.github.io/ronin/referencia/comandos/';

// Single source for every command the supervisor recognizes after a mention.
// Adding a command means adding it here too, or a correct use of it gets
// answered as "unknown command" instead of reaching its flow.
const COMMANDS: CommandSpec[] = [
  {
    name: 'fix-comments',
    scopes: ['pr'],
    usage: '/fix-comments',
    summary: 'Aplico los hilos de review abiertos, respondo en cada uno y resuelvo los que cambié. Para excluir uno, resuélvelo antes.',
  },
  {
    name: 'preview',
    scopes: ['pr'],
    usage: '/preview [aplicación] [qué datos quieres]',
    aliases: ['preview-stop', 'preview-off', 'preview-down'],
    summary:
      'Levanto la aplicación con el código del pull request y los datos que piden sus pasos de prueba (más lo que me pidas), y te paso la URL. Se actualiza con cada commit y se baja sola; `/preview stop` la baja antes, `/preview` otra vez la levanta de cero.',
  },
  {
    name: 'auto-merge',
    scopes: ['pr'],
    usage: '/auto-merge [off]',
    aliases: ['automerge', ...['off', 'stop', 'cancel'].flatMap((w) => [`auto-merge-${w}`, `automerge-${w}`])],
    summary: 'Mergeo el pull request apenas esté aprobado y con los checks en verde (label `ronin:auto-merge`). `/auto-merge off` lo cancela.',
  },
  {
    name: 'resolve-conflicts',
    scopes: ['pr'],
    usage: '/resolve-conflicts',
    aliases: ['conflicts', 'fix-conflicts', 'resolve-conflict'],
    summary:
      'Traigo la base con un merge y resuelvo los conflictos conservando los dos lados. Si uno necesita una decisión del equipo, no subo nada y te digo por qué.',
  },
  {
    name: 'spike',
    scopes: ['issue'],
    usage: '/spike <aplicación> [instrucción]',
    summary: 'Investigo sin tocar código y agrego el contexto al issue. Solo en issues que no me asignaron.',
    validateArgs: (rest) => SPIKE_HAS_APP_NAME_RE.test(rest),
  },
  {
    name: 'spec',
    scopes: ['issue'],
    usage: '/spec <aplicación> [instrucción]',
    summary: 'Convierto el pedido en un spec, en un pull request; al aprobarlo, lo implemento en slices.',
    validateArgs: (rest) => SPIKE_HAS_APP_NAME_RE.test(rest),
  },
  {
    name: 'prototype',
    scopes: ['issue'],
    usage: '/prototype <aplicación> [qué mostrar]',
    summary:
      'Aplico un cambio borrador y dejo en el issue las capturas del antes y el después, con el diff, sin abrir pull request. Solo en issues que no me asignaron.',
    validateArgs: (rest) => SPIKE_HAS_APP_NAME_RE.test(rest),
  },
  {
    name: 'explore',
    scopes: ['issue'],
    usage: '/explore <aplicación> [cantidad de funciones] [en qué fijarse]',
    summary:
      'Uso las funciones que toca el issue como cada rol, en desktop y mobile, y dejo las propuestas en el pull request de exploración, sin tocar el código.',
    validateArgs: (rest) => SPIKE_HAS_APP_NAME_RE.test(rest),
  },
  {
    name: 'help',
    scopes: ['pr', 'issue'],
    usage: '/help',
    summary: 'Muestro esta lista.',
  },
];

const FREE_TEXT_PR_SUMMARY =
  'En mi pull request o en un hilo de review: lo aplico si es concreto, o te digo por qué no. En el pull request de otra persona: una review enfocada en tu pedido.';

export type MetaCommand =
  | { kind: 'help' }
  // A mention with no command on an issue: there it does nothing.
  | { kind: 'free-text' }
  | { kind: 'wrong-context'; command: string }
  | { kind: 'bad-usage'; command: string }
  | { kind: 'unknown'; token: string; suggestion?: string };

// `login` is not escaped for regex metacharacters — same reasoning as
// mentions.ts's mentionsHandle: it's operator config, and a GitHub login is
// only alphanumerics and hyphens. Only the token *right after* the mention
// counts, so "@ronin revisá /src/foo.ts" stays free text. `rest` is
// whatever follows that token on the same line, for validateArgs.
function commandToken(body: string, login: string): { token: string; rest: string } | null {
  const match = body.match(new RegExp(`\\B@${login}\\s+/([\\w-]+)([^\\n]*)`, 'i'));
  return match ? { token: match[1].toLowerCase(), rest: match[2] } : null;
}

// null means "not a meta-command": either there's no command token at all
// (free text) or it's a real command used correctly where it applies, so
// the caller lets it through to its normal flow.
export function classifyMetaCommand(body: string, login: string, context: CommandContext): MetaCommand | null {
  const parsed = commandToken(body, login);
  if (parsed === null) return null;
  const { token, rest } = parsed;
  if (token === 'help') return { kind: 'help' };
  const command = COMMANDS.find((c) => c.name === token || c.aliases?.includes(token));
  if (command) {
    if (!command.scopes.includes(context)) return { kind: 'wrong-context', command: command.name };
    if (command.validateArgs && !command.validateArgs(rest)) return { kind: 'bad-usage', command: command.name };
    return null;
  }
  const suggestion = suggestCommand(token, context);
  return suggestion ? { kind: 'unknown', token, suggestion } : { kind: 'unknown', token };
}

export function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = curr;
  }
  return prev[b.length];
}

// Only suggests commands that apply in this context — suggesting one that
// would just bounce back as wrong-context isn't a useful correction.
export function suggestCommand(token: string, context: CommandContext): string | undefined {
  const candidates = COMMANDS.filter((c) => c.scopes.includes(context)).map((c) => c.name);
  let best: { name: string; distance: number } | undefined;
  for (const name of candidates) {
    const distance = levenshtein(token, name);
    if (distance <= 2 && (!best || distance < best.distance)) best = { name, distance };
  }
  if (best) return best.name;
  return token.length >= 3 ? candidates.find((name) => name.startsWith(token)) : undefined;
}

function scopeLabel(scopes: CommandContext[]): string {
  return scopes.includes('pr') ? 'pull requests' : 'issues';
}

export function renderCommandTable(login: string, context: CommandContext): string {
  const rows = COMMANDS.filter((c) => c.scopes.includes(context)).map((c) => `| \`@${login} ${c.usage}\` | ${c.summary} |`);
  if (context === 'pr') rows.unshift(`| \`@${login} <pedido>\` | ${FREE_TEXT_PR_SUMMARY} |`);
  return ['| Comando | Qué hace |', '|---|---|', ...rows].join('\n');
}

// /help answers with the table; everything else, in one line (#678): what
// was wrong, and where the list is.
export function renderMetaReply(meta: MetaCommand, login: string, context: CommandContext): string {
  const list = `\`@${login} /help\` lista los comandos.`;
  if (meta.kind === 'help')
    return ['Los comandos que puedes usar aquí:', '', renderCommandTable(login, context), '', `Más detalle en la [documentación](${COMMANDS_DOCS_URL}).`].join(
      '\n',
    );
  if (meta.kind === 'free-text') return `En un issue no atiendo pedidos en palabras: para que lo implemente, asígname el issue. ${list}`;
  if (meta.kind === 'wrong-context') {
    const command = COMMANDS.find((c) => c.name === meta.command);
    const where = command ? scopeLabel(command.scopes) : context === 'pr' ? 'issues' : 'pull requests';
    return `\`/${meta.command}\` solo funciona en ${where}. ${list}`;
  }
  if (meta.kind === 'bad-usage') {
    const command = COMMANDS.find((c) => c.name === meta.command);
    return `Uso: \`@${login} ${command?.usage}\`.`;
  }
  const guess = meta.suggestion ? ` ¿Quisiste decir \`/${meta.suggestion}\`?` : '';
  return `No conozco \`/${meta.token}\`.${guess} ${list}`;
}

export { HELP_FOOTER_MARKER };

// The answer to a mention once orders go only by the dashboard
// (docs/INTEGRATIONS.md §8, step 4): where to ask instead. `itemUrl`: the
// issue or PR there.
export function renderMovedReply(context: CommandContext, itemUrl?: string): string {
  const item = context === 'pr' ? 'este pull request' : 'este issue';
  const where = itemUrl ? `[la ficha de ${item}](${itemUrl})` : `la ficha de ${item}`;
  return [
    `Ya no leo pedidos en los comentarios: lo que necesites de mí, pídelo desde el tablero de ronin, en ${where}.`,
    ...(context === 'pr' ? ['', 'En mis pull requests, las reviews que piden cambios las sigo atendiendo.'] : []),
  ].join('\n');
}

// Appended by the supervisor (tick.ts's planIssue) to every PR ronin
// opens. Idempotent via the marker, so it's safe to call every tick.
// `itemUrl`: the PR on ronin's dashboard (#446), where what's asked from
// there and ronin's answers are, instead of comments here. `commands`:
// whether orders in comments are read (mentions.ts's commentOrders); if
// not, there's no table of them.
export function withHelpFooter(body: string, login: string, itemUrl?: string, commands = true): string {
  if (body.includes(HELP_FOOTER_MARKER)) return body;
  const table = [
    '<details>',
    '<summary>🥷 Comandos de ronin</summary>',
    '',
    renderCommandTable(login, 'pr'),
    '',
    `Más detalle en la [documentación](${COMMANDS_DOCS_URL}).`,
    '</details>',
  ];
  const footer = [
    HELP_FOOTER_MARKER,
    ...(itemUrl
      ? [
          commands
            ? `🥷 [Abrir en el tablero de ronin](${itemUrl}): ahí están los pedidos que se le hacen desde el tablero y sus respuestas.`
            : `🥷 [Abrir en el tablero de ronin](${itemUrl}): lo que necesites de ronin en este pull request se pide desde ahí, y ahí están sus respuestas.`,
          ...(commands ? [''] : []),
        ]
      : []),
    ...(commands ? table : []),
  ].join('\n');
  return body.trim() ? `${body.trimEnd()}\n\n${footer}` : footer;
}
