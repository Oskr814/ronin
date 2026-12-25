import { memo, useMemo } from 'react';
import { lineMark } from '@apps/dashboard/src/lib/chat/refs.js';
import type { Line } from '../diff.js';
import { highlightLines, useSyntax } from '../syntax.js';

// Coloring is done in one go: past this many lines the page would stop for a while.
const MAX_COLORED = 5000;

interface Props {
  item: string;
  path: string;
  lines: Line[];
  // The ones the pull request adds.
  added: Set<number | undefined>;
  // The one the address says.
  line: number | undefined;
  // What of the chat is on it (chatMark): its lines are drawn again when it changes.
  chat: string;
  pick(line: number): void;
}

// The lines of a file shown whole (#1146), drawn again only when something of
// theirs changed: the page around them is, on every read.
export const WholeCode = memo(function WholeCode({ item, path, lines, added, line, pick }: Props) {
  const colored = useSyntax(path) && lines.length <= MAX_COLORED;
  const colors = useMemo(() => (colored ? highlightLines(path, lines) : new Map<string, string>()), [colored, path, lines]);

  return (
    <table className="fdiff">
      <colgroup>
        <col className="cn" />
        <col />
      </colgroup>
      <tbody>
        {lines.map(({ n, text }) => {
          const html = colors.get(`n${n}`);

          return (
            <tr key={n} data-line={n} className={`ln ${added.has(n) ? 'add' : 'eq'}${n === line ? ' sel' : ''}${lineMark(item, path, n)}`}>
              <td className="n fl" title="Enlazar esta línea" onClick={() => pick(n!)}>
                {n}
              </td>
              <td className="c">{html === undefined ? text : <span className="hl" dangerouslySetInnerHTML={{ __html: html }} />}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
});
