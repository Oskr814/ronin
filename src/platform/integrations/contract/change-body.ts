// What ronin writes in the description of a change it opens, and reads
// back from it (#970: the core's, for whatever code integration): its footer, the line that ties it to its
// work, the works it closes, and the questions it leaves.

// Where ronin's own footer starts in the body of a PR it opened: a hidden
// marker (withDashboardFooter). What goes before it is the PR's
// description, which ronin rewrites and links to Linear above the footer.
// The name stays from when the footer was the commands table: PRs already
// open carry it.
export const HELP_FOOTER_MARKER = '<!-- ronin:help -->';

// The footer of every PR ronin opens: only the marker, which GitHub
// doesn't show. It used to carry the link to the PR's item in the tablero
// (#831); it no longer does, so a PR in the team's organization says
// nothing of ronin. Idempotent: a body that already has it is left as it is.
export function withDashboardFooter(body: string): string {
  if (body.includes(HELP_FOOTER_MARKER)) return body;

  return body.trim() ? `${body.trimEnd()}\n\n${HELP_FOOTER_MARKER}` : HELP_FOOTER_MARKER;
}

// The first line of a PR ronin opened for a work (#501, plan B's B4): the
// reference its issues integration gives ("Closes #12", "Parte de #12",
// "Fixes ENG-12"), with this marker, so a rewrite of the description keeps
// it as it is (bodyKeepsWhatItMust).
export const WORK_REF_MARKER = '<!-- ronin:work -->';

export function withWorkReference(reference: string, body: string): string {
  return `${reference} ${WORK_REF_MARKER}\n\n${body.trimStart()}`;
}

// The issues a PR body would close on merge, by GitHub's closing keywords
// ("Closes #9", "fixes: #9", "Resolved owner/repo#9"), in this repo or
// another. A slice PR of an issue with several slices must have none: merged,
// it would close the issue with slices still to do, and ronin would take it
// for done (#515 of contoso, after slice 1 of 12).
export function closingRefs(body: string): string[] {
  const refs = body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?[ \t]+((?:[\w.-]+\/[\w.-]+)?#\d+)\b/gi);
  return [...new Set([...refs].map((m) => m[1]!.toLowerCase()))];
}

// What a new description must keep of the current one: its "Closes #N"
// first line, which links the PR to its issue, and ronin's help footer, from
// its marker on. It closes no issue the current one doesn't. Null when it
// keeps them; the reason otherwise.
export function bodyKeepsWhatItMust(current: string, next: string): string | null {
  // The line ronin put on top: the work's reference (B4), or the
  // "Closes #N" of the PRs opened before it.
  const first = current.trimStart().split('\n')[0]!;
  const keep = first.includes(WORK_REF_MARKER) ? first : /^Closes #\d+/i.exec(first)?.[0];
  if (keep && !next.trimStart().startsWith(keep)) return `la descripción tiene que seguir empezando con "${keep}"`;
  const had = new Set(closingRefs(current));
  const added = closingRefs(next).filter((ref) => !had.has(ref));
  if (added.length > 0) return `la descripción no puede cerrar issues que antes no cerraba: saca "${added.join('", "')}"`;
  const at = current.indexOf(HELP_FOOTER_MARKER);
  if (at >= 0 && !next.trimEnd().endsWith(current.slice(at).trimEnd()))
    return `todo desde la línea "${HELP_FOOTER_MARKER}" tiene que quedar exactamente como está`;
  return null;
}

// The section where ronin leaves what only a person can decide: in a PR's
// description, its internal review (#194), and while it has a question,
// auto-merge waits (domains/develop/auto-merge.ts); in an issue (#660),
// a spike in its body or a run that stopped to ask in a comment.
export const QUESTIONS_SECTION = 'Preguntas';

// What the «Preguntas» section of a PR body says, up to the next section, the
// folded «Cómo probar» (its steps are numbered too) or the footer, without its hidden options; empty when there is none.
export function openQuestions(body: string): string {
  return visibleMarkdown(questionsSection(body));
}

// What GitHub shows of a comment or a review: HTML comments (`<!-- … -->`)
// are markers, not the text. A review that is only one of those is empty.
export function visibleMarkdown(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, '').trim();
}

const DECIDED = ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'];

// A review GitHub shows: it decided something, or it has words besides an
// HTML comment. An empty COMMENT review is the wrapper of inline comments.
export function reviewSaysSomething(body: string, state: string): boolean {
  return Boolean(visibleMarkdown(body) || DECIDED.includes(state));
}

function questionsSection(body: string): string {
  const lines = body.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^##[ \\t]+${QUESTIONS_SECTION}[ \\t]*$`).test(l));
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  // Only that block: another folded one may have questions after it, and auto-merge waits for them.
  const testSteps = (i: number) => /^<details>\s*<summary>Cómo probar<\/summary>/.test(rest.slice(i, i + 2).join('\n'));
  const end = rest.findIndex((l, i) => /^##[ \t]/.test(l) || l.startsWith(HELP_FOOTER_MARKER) || testSteps(i));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

// Each question's suggested answers go right under it, hidden from GitHub's
// view of the description: `<!-- ronin:opciones ["…", "…"] -->`. The
// dashboard shows them as buttons; removing a question removes them with it.
export const OPTIONS_MARKER = 'ronin:opciones';

export interface PrQuestion {
  // What the person reads: the question and why it matters, as markdown.
  text: string;
  options: string[];
}

// The open questions one by one, with their options (none when they have
// no hidden block, or it can't be read): of a PR's description, an issue's
// body or a comment.
export function questionsIn(body: string): PrQuestion[] {
  return questionsSection(body)
    .split(/^(?=\d+\.[ \t])/m)
    .flatMap((item) => {
      if (!/^\d+\.[ \t]/.test(item)) return [];
      let options: string[] = [];
      const hidden = new RegExp(`<!--[ \\t]*${OPTIONS_MARKER}([\\s\\S]*?)-->`).exec(item);
      if (hidden) {
        try {
          const parsed: unknown = JSON.parse(hidden[1]);
          if (Array.isArray(parsed)) options = parsed.filter((o): o is string => typeof o === 'string' && o.trim() !== '').map((o) => o.trim());
        } catch {
          // A block that doesn't read leaves the question without options.
        }
      }
      const text = item
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/^\d+\.[ \t]+/, '')
        .replace(/\n[ \t]+/g, '\n')
        .trim();
      return text ? [{ text, options }] : [];
    });
}

// The questions ronin asked in a comment, when it stopped to ask (#660): the
// latest comment with a «Preguntas» section whose questions carry ronin's
// options, which a person's comment doesn't.
export function commentQuestions(comments: Array<{ body: string }>): PrQuestion[] {
  for (const c of [...comments].reverse()) {
    if (!c.body.includes(OPTIONS_MARKER)) continue;
    const questions = questionsIn(c.body);
    if (questions.some((q) => q.options.length)) return questions;
  }
  return [];
}

// An issue's open questions: its body's (a spike's), then the ones of the
// comment where ronin stopped to ask.
export function issueQuestions(body: string, comments: Array<{ body: string }>): PrQuestion[] {
  return [...questionsIn(body), ...commentQuestions(comments)];
}
