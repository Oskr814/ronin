import type { MouseEvent } from 'react';
import { useMarkdown, useShell } from '@apps/dashboard/src/shell/hooks.js';

export function Markdown({ text, repo }: { text: string; repo: string }) {
  const shell = useShell();
  const markdown = useMarkdown();
  // A #123 the sidebar has opens here.
  const click = (e: MouseEvent) => {
    const ref = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-ref]')?.dataset.ref;
    if (ref && markdown.hasItem(ref)) {
      e.preventDefault();
      shell.openItem(ref);
    }
  };
  return <div className="md reu-md" onClick={click} dangerouslySetInnerHTML={{ __html: markdown.html(text, repo) }} />;
}
