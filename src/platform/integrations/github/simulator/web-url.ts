// The address the simulated GitHub's html_url links point at: what a browser
// opens (SimulatorOptions.webUrl), github.com by default. One per process: the
// last simulator started sets it.
export const DEFAULT_WEB_URL = 'https://github.com';

export let WEB = DEFAULT_WEB_URL;

export function setWebUrl(url: string | undefined): void {
  WEB = (url ?? DEFAULT_WEB_URL).replace(/\/+$/, '');
}
