import { config } from '@platform/config/config.js';

const GITHUB = 'https://github.com';

// A link to GitHub's web, the one a person's browser opens: github.com, or the
// installation's address (RONIN_GITHUB_WEB_URL) in the demo.
export const githubWeb = (path: string): string => `${config.githubWebUrl}/${path.replace(/^\/+/, '')}`;

// Whether it is a link to that web: github.com's or the configured one.
export const isGithubWebUrl = (url: string): boolean => [GITHUB, config.githubWebUrl].some((base) => url.startsWith(`${base}/`));
