// An account's login, compared as the same account however an API writes
// it (#610, #970: the core's, not GitHub's alone). GitHub writes an App's
// bot as `<slug>[bot]` in REST and in webhooks, `<slug>` in GraphQL, and
// `app/<slug>` in `gh`'s lists. Without case.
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
