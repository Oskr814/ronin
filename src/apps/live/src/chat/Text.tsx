import { useMemo } from 'react';
import { cleanMarkdown, markMentions } from '@ui/markdown.js';

// What ronin and the people write, as the dashboard's column draws it
// (#1173): its markdown, cleaned (ui/markdown.ts), with the same lists,
// headings, code and links. Without images: the preview's page wouldn't
// load them. `mentions`: with whom it mentions set apart (#1198).
export function Text({ text, mentions = false }: { text: string; mentions?: boolean }) {
  const html = useMemo(() => {
    const clean = cleanMarkdown(text.trim(), { images: false }).trim();

    return mentions ? markMentions(clean) : clean;
  }, [text, mentions]);

  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}
