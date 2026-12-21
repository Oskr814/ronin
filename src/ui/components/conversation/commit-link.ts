// ronin's line after it makes a change (domains/chat/change-ops.ts):
// «Quedó en el commit `abc1234`, sin enviar: …». Its SHA, a link to that
// commit in Archivos: `href` says where, the dashboard's page or, from the
// preview, the dashboard in another tab.
const LINE = /(Quedó en el commit )`([0-9a-f]{7,40})`/g;

export const linkCommit = (text: string, href: (sha: string) => string): string =>
  text.replace(LINE, (_, said: string, sha: string) => `${said}[\`${sha}\`](${href(sha)})`);

// In the dashboard, the link is this, and its page opens the commit.
export const COMMIT_HASH = '#commit=';
