import type { MouseEvent } from 'react';
import { markMentions } from '@ui/markdown.js';
import { type ShellActions, useMarkdown, useShell } from '../shell/hooks.js';

// Markdown from GitHub, cleaned (lib/md.ts), in a `<div class="md">`. A
// #123 the sidebar has opens its page here.

function openRef(shell: ShellActions, hasItem: (key: string) => boolean, e: MouseEvent) {
  const ref = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-ref]')?.dataset.ref;
  if (ref && hasItem(ref)) {
    e.preventDefault();
    shell.openItem(ref);
  }
}

// `mentions`: with whom it mentions set apart, for a text that goes out in someone's name (#1198).
export function Md({ text, repo, className = 'md', mentions = false }: { text: string; repo: string; className?: string; mentions?: boolean }) {
  const shell = useShell();
  const markdown = useMarkdown();
  const html = markdown.html(text, repo);

  return (
    <div
      className={className}
      onClick={(e) => openRef(shell, markdown.hasItem, e)}
      dangerouslySetInnerHTML={{ __html: mentions ? markMentions(html) : html }}
    />
  );
}
