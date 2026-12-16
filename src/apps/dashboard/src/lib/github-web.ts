import { S } from '@apps/dashboard/src/shell/state/store.js';

const GITHUB = 'https://github.com';

// The address of GitHub's web the server links to (the snapshot's githubWeb);
// until the snapshot arrives, github.com.
const base = (): string => S.snap?.githubWeb || GITHUB;

export const githubWebUrl = (path: string): string => `${base()}/${path.replace(/^\/+/, '')}`;

// Whether it is a link to GitHub's web: github.com's or the installation's.
export const isGithubUrl = (url: string): boolean => [GITHUB, base()].some((b) => url.startsWith(`${b}/`));
