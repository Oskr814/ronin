// The slice checklist in a GitHub issue's description (templates/tracking-issue.md):
// "- [ ] Slice 1: Modelo de datos — PR: _pending_"
// "- [x] Slice 2: Endpoint de creación — PR: #123"
//
// Since plan B's B3 (#501) it's how GitHub Issues shows a work's tasks: the
// model has them, and GithubIssues.reflectTasks writes this checklist from
// them. Read from the description only by the import, for a work the model
// doesn't have yet, and by the dashboard until it reads works (B5).
const SLICE_LINE_RE = /^- \[([ x])\] Slice (\d+): (.+?) — PR: (.+)$/;

export interface Slice {
  index: number; // 0-based
  title: string;
  checked: boolean;
  prNumber: number | null;
}

// A line of the checklist as it's written: the PR as `#N`, or as the
// whole key when it's in another repo.
export interface ChecklistLine {
  position: number;
  title: string;
  checked: boolean;
  pr: string | null;
}

function parseLine(line: string): Slice | null {
  const match = line.match(SLICE_LINE_RE);
  if (!match) return null;
  const [, checkMark, number, title, pr] = match;
  const prMatch = pr.match(/^#(\d+)$/);
  return {
    index: Number(number) - 1,
    title,
    checked: checkMark === 'x',
    prNumber: prMatch ? Number(prMatch[1]) : null,
  };
}

export function renderLine(line: ChecklistLine): string {
  return `- [${line.checked ? 'x' : ' '}] Slice ${line.position}: ${line.title} — PR: ${line.pr ?? '_pending_'}`;
}

// The slices of a description.
export function parseSlices(body: string): Slice[] {
  return body
    .split('\n')
    .map(parseLine)
    .filter((s): s is Slice => s !== null);
}

// The description with this checklist: in place of the lines it already
// has (from the first to the last, what's between them too), else under
// its `## Slices` heading, else in a section of its own at the end. The
// rest of the description, a person's, stays as it is. A single slice is the
// issue itself: it isn't added, only followed where it already was.
export function withChecklist(body: string, lines: ChecklistLine[]): string {
  const rendered = lines.map(renderLine);
  const all = body.split('\n');
  const first = all.findIndex((l) => parseLine(l) !== null);

  if (first !== -1) {
    const last = all.length - 1 - [...all].reverse().findIndex((l) => parseLine(l) !== null);
    return [...all.slice(0, first), ...rendered, ...all.slice(last + 1)].join('\n');
  }

  if (rendered.length < 2) return body;

  const heading = all.findIndex((l) => /^##\s+Slices\s*$/.test(l));
  if (heading !== -1) return [...all.slice(0, heading + 1), '', ...rendered, ...all.slice(heading + 1)].join('\n');

  const trimmed = body.trimEnd();
  return `${trimmed ? `${trimmed}\n\n` : ''}## Slices\n\n${rendered.join('\n')}\n`;
}
