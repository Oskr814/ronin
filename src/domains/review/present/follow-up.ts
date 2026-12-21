// How many of a PR's commits (the oldest first) came after `since`: null
// if it isn't among them any more (a force push), and the PR is read whole.
export function commitsAfter(commits: Array<{ sha: string }>, since: string): number | null {
  const at = commits.findIndex((c) => c.sha === since);

  return at < 0 ? null : commits.length - 1 - at;
}
