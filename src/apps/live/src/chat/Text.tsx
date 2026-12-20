import { useMemo } from 'react';
import { cleanMarkdown } from '@ui/markdown.js';

// What ronin and the people write, as the dashboard's column draws it
// (#1173): its markdown, cleaned (ui/markdown.ts), with the same lists,
// headings, code and links. Without images: the preview's page wouldn't
// load them.
export function Text({ text }: { text: string }) {
  const html = useMemo(() => cleanMarkdown(text.trim(), { images: false }).trim(), [text]);

  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}
