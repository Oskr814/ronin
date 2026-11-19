// A GitHub login as each of GitHub's APIs writes it (#610): a GitHub App's
// bot is `<slug>[bot]` in REST and in webhooks, `<slug>` in GraphQL, and
// `app/<slug>` in `gh`'s lists. The same account, compared without case.
export function loginKey(login: string | null | undefined): string {
  return (login ?? '')
    .trim()
    .toLowerCase()
    .replace(/^app\//, '')
    .replace(/\[bot\]$/, '');
}

export function sameLogin(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = loginKey(a);
  return key !== '' && key === loginKey(b);
}
