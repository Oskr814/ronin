import { useQuery } from '@tanstack/react-query';
import type { MouseEvent } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { chooseCommit } from '@apps/dashboard/src/pages/item/files/commits.js';
import { showCommit } from '@apps/dashboard/src/pages/item/files/components/ChangesPanel.js';
import { goFile } from '@apps/dashboard/src/pages/item/files/model.js';
import { COMMIT_HASH, linkCommit } from '@ui/components/conversation/commit-link.js';
import { fileOfHref, linkFiles } from '@ui/components/conversation/file-links.js';
import { detailQuery, showDoc } from '../state.js';
import { uncoverPage } from '../state/chat.js';

// What a message says. A change's commit, and the files of the page's pull
// request that ronin names, are links that open Archivos on them, on this page.
export function AnswerText({ text, repo, item, files }: { text: string; repo: string; item: string | null; files: boolean }) {
  // As the page read it: the chat doesn't ask for it.
  const pr = useQuery({ ...detailQuery(item ?? ''), enabled: false }).data?.pr;
  const said = linkCommit(text, (sha) => `${COMMIT_HASH}${sha}`);

  const open = (e: MouseEvent) => {
    const href = (e.target as HTMLElement).closest('a')?.getAttribute('href');
    if (!item || !href) return;

    const file = fileOfHref(href);
    if (!file && !href.startsWith(COMMIT_HASH)) return;

    e.preventDefault();
    if (file) {
      // The whole pull request: the file may not be in the commit looked at.
      chooseCommit(item, null);
      goFile(item, file.path, { line: file.line });
      showDoc(item, 'files');
    } else showCommit(item, href.slice(COMMIT_HASH.length));
    // On a phone the chat is over the page.
    uncoverPage();
  };

  return (
    <div className="answer-text" onClick={open}>
      <Md text={files ? linkFiles(said, pr?.files ?? []) : said} repo={repo} />
    </div>
  );
}
