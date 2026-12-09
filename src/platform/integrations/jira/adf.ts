// JIRA keeps descriptions and comments in its own document format (ADF,
// Atlassian Document Format); ronin writes and reads Markdown. This turns
// one into the other for what ronin writes (paragraphs, headings, lists,
// code, quotes, rules, bold, italics, inline code and links), and reads
// the rest of what a person can write in JIRA as plain text, so nothing
// is lost silently: a mention as @name, an image as its link.

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: AdfNode[];
}

export interface AdfDoc extends AdfNode {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

// ── Markdown → ADF ──

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(https?:\/\/[^\s<>()]+)/;

function inline(text: string, marks: AdfNode['marks'] = []): AdfNode[] {
  const nodes: AdfNode[] = [];
  let rest = text;

  while (rest) {
    const match = INLINE.exec(rest);
    if (!match) {
      nodes.push(textNode(rest, marks));
      break;
    }
    if (match.index > 0) nodes.push(textNode(rest.slice(0, match.index), marks));

    const [token, code, strong, link, em, bare] = match;
    if (code) nodes.push(textNode(code.slice(1, -1), [...marks, { type: 'code' }]));
    else if (strong) nodes.push(...inline(strong.slice(2, -2), [...marks, { type: 'strong' }]));
    else if (link) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(link)!;
      nodes.push(...inline(label!, [...marks, { type: 'link', attrs: { href } }]));
    } else if (em) nodes.push(...inline(em.slice(1, -1), [...marks, { type: 'em' }]));
    else if (bare) nodes.push(textNode(bare, [...marks, { type: 'link', attrs: { href: bare } }]));
    rest = rest.slice(match.index + token.length);
  }

  return nodes;
}

function textNode(text: string, marks: AdfNode['marks']): AdfNode {
  return marks && marks.length ? { type: 'text', text, marks } : { type: 'text', text };
}

function paragraph(lines: string[]): AdfNode {
  const content: AdfNode[] = [];
  lines.forEach((line, i) => {
    if (i) content.push({ type: 'hardBreak' });
    content.push(...inline(line));
  });

  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

// A list from its lines, with nested lists by indentation.
function list(lines: string[], start: number): { node: AdfNode; next: number } {
  const first = LIST_ITEM.exec(lines[start]!)!;
  const indent = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const items: AdfNode[] = [];
  let i = start;

  while (i < lines.length) {
    const m = LIST_ITEM.exec(lines[i]!);
    if (!m || m[1]!.length < indent) break;
    if (m[1]!.length > indent) {
      const nested = list(lines, i);
      items[items.length - 1]?.content!.push(nested.node);
      i = nested.next;
      continue;
    }
    if (/\d/.test(m[2]!) !== ordered) break;

    items.push({ type: 'listItem', content: [paragraph([m[3]!])] });
    i++;
  }

  return { node: { type: ordered ? 'orderedList' : 'bulletList', content: items }, next: i };
}

export function markdownToAdf(markdown: string): AdfDoc {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const content: AdfNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^```\s*([\w+-]*)\s*$/.exec(line);
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);

    if (!line.trim()) {
      i++;
    } else if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]!); i++) code.push(lines[i]!);
      i++;
      content.push({
        type: 'codeBlock',
        ...(fence[1] ? { attrs: { language: fence[1] } } : {}),
        ...(code.length ? { content: [{ type: 'text', text: code.join('\n') }] } : {}),
      });
    } else if (heading) {
      content.push({ type: 'heading', attrs: { level: heading[1]!.length }, content: inline(heading[2]!) });
      i++;
    } else if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      content.push({ type: 'rule' });
      i++;
    } else if (LIST_ITEM.test(line)) {
      const made = list(lines, i);
      content.push(made.node);
      i = made.next;
    } else if (/^>\s?/.test(line)) {
      const quoted: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]!); i++) quoted.push(lines[i]!.replace(/^>\s?/, ''));
      content.push({ type: 'blockquote', content: markdownToAdf(quoted.join('\n')).content });
    } else {
      const text: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!); i++) text.push(lines[i]!);
      content.push(paragraph(text));
    }
  }

  return { type: 'doc', version: 1, content };
}

function startsBlock(line: string): boolean {
  return /^```/.test(line) || /^#{1,6}\s/.test(line) || /^>\s?/.test(line) || LIST_ITEM.test(line) || /^(-{3,}|\*{3,}|_{3,})\s*$/.test(line);
}

// ── ADF → Markdown ──

function inlineText(nodes: AdfNode[] = []): string {
  return nodes.map(inlineNode).join('');
}

function inlineNode(node: AdfNode): string {
  switch (node.type) {
    case 'text': {
      let text = node.text ?? '';
      const marks = node.marks ?? [];
      if (marks.some((m) => m.type === 'code')) text = `\`${text}\``;
      if (marks.some((m) => m.type === 'em')) text = `*${text}*`;
      if (marks.some((m) => m.type === 'strong')) text = `**${text}**`;
      const link = marks.find((m) => m.type === 'link');
      const href = link?.attrs?.href as string | undefined;
      if (href) text = href === node.text ? href : `[${text}](${href})`;
      return text;
    }
    case 'hardBreak':
      return '\n';
    case 'mention':
      return String(node.attrs?.text ?? '@alguien');
    case 'emoji':
      return String(node.attrs?.text ?? node.attrs?.shortName ?? '');
    case 'inlineCard':
      return String(node.attrs?.url ?? '');
    case 'date':
      return new Date(Number(node.attrs?.timestamp)).toISOString().slice(0, 10);
    case 'status':
      return `[${String(node.attrs?.text ?? '')}]`;
    default:
      return inlineText(node.content);
  }
}

function block(node: AdfNode, depth = 0): string {
  const children = node.content ?? [];
  switch (node.type) {
    case 'paragraph':
      return inlineText(children);
    case 'heading':
      return `${'#'.repeat(Number(node.attrs?.level ?? 1))} ${inlineText(children)}`;
    case 'codeBlock':
      return `\`\`\`${String(node.attrs?.language ?? '')}\n${inlineText(children)}\n\`\`\``;
    case 'rule':
      return '---';
    case 'blockquote':
      return children
        .map((c) => block(c, depth))
        .join('\n\n')
        .split('\n')
        .map((l) => `> ${l}`.trimEnd())
        .join('\n');
    case 'bulletList':
    case 'orderedList':
      return children
        .map((item, n) => {
          const bullet = node.type === 'orderedList' ? `${n + 1}.` : '-';
          const [first, ...rest] = item.content ?? [];
          const head = `${'  '.repeat(depth)}${bullet} ${first ? block(first, depth + 1) : ''}`;
          return [head, ...rest.map((c) => block(c, depth + 1))].join('\n');
        })
        .join('\n');
    case 'mediaSingle':
    case 'mediaGroup':
      return children.map((m) => `![${String(m.attrs?.alt ?? 'imagen')}](${String(m.attrs?.url ?? m.attrs?.id ?? '')})`).join('\n');
    case 'table':
      return children.map((row) => `| ${(row.content ?? []).map((cell) => (cell.content ?? []).map((c) => block(c)).join(' ')).join(' | ')} |`).join('\n');
    case 'panel':
    case 'expand':
    case 'nestedExpand':
      return children.map((c) => block(c, depth)).join('\n\n');
    default:
      return children.length ? children.map((c) => block(c, depth)).join('\n\n') : inlineNode(node);
  }
}

export function adfToMarkdown(doc: AdfNode | string | null | undefined): string {
  if (!doc) return '';
  if (typeof doc === 'string') return doc;

  return (doc.content ?? []).map((n) => block(n)).join('\n\n');
}
