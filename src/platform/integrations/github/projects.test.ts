import { describe, expect, it } from 'vitest';
import { IntegrationError } from '../contract/errors.js';
import { GithubProjects, PROJECTS_Q } from './projects.js';
import { repoOf } from './shared.js';

// GitHub's projects (#954), against a GitHub that answers their GraphQL: a
// parent issue with its sub-issues and a milestone with its issues, done
// only when closed as completed, found by number, link or name, and which
// one an issue is in (its parent first).

const REPO = 'northwind/shoppingcart';
const kid = (number: number, title: string, state: 'OPEN' | 'CLOSED', stateReason: string | null = null, prs: unknown[] = []) => ({
  number,
  title,
  url: `https://github.com/${REPO}/issues/${number}`,
  state,
  stateReason,
  repository: { nameWithOwner: REPO },
  closedByPullRequestsReferences: { nodes: prs },
});
const KIDS = [
  kid(21, 'Guardar la dirección', 'CLOSED', 'COMPLETED', [
    { number: 31, url: `https://github.com/${REPO}/pull/31`, state: 'MERGED', isDraft: false, author: { login: 'ronin' } },
  ]),
  kid(22, 'Validar el stock', 'OPEN', null, [
    { number: 41, url: `https://github.com/${REPO}/pull/41`, state: 'OPEN', isDraft: true, author: { login: 'beto' } },
  ]),
  kid(23, 'Correo de confirmación', 'CLOSED', 'NOT_PLANNED'),
];

function setup() {
  const graphql = async <T>(query: string, vars: Record<string, unknown> = {}): Promise<T> => {
    const answer = (data: unknown) => data as T;
    if (query === PROJECTS_Q.parent) {
      const subIssues = vars.number === 20 ? { totalCount: 3, nodes: KIDS } : { totalCount: 0, nodes: [] };
      return answer({
        repository: {
          issue: {
            number: vars.number,
            title: 'Checkout en un paso',
            body: 'Todo junto',
            url: `https://github.com/${REPO}/issues/${vars.number}`,
            state: 'OPEN',
            subIssues,
          },
        },
      });
    }
    if (query === PROJECTS_Q.milestone) {
      if (vars.number !== 3) throw new IntegrationError('not_found', 'no hay milestone');
      return answer({
        repository: {
          milestone: { number: 3, title: 'Checkout', description: null, url: `https://github.com/${REPO}/milestone/3`, state: 'OPEN', issues: { nodes: KIDS } },
        },
      });
    }
    if (query === PROJECTS_Q.parentBlockers || query === PROJECTS_Q.milestoneBlockers) {
      const of = (number: number, repo = REPO) => ({ number, repository: { nameWithOwner: repo } });
      const nodes = [
        { ...of(21), blockedBy: { nodes: [] } },
        { ...of(22), blockedBy: { nodes: [of(7, 'northwind/api')] } },
      ];
      return answer({ repository: { group: { issues: { nodes } } } });
    }
    if (query === PROJECTS_Q.milestones)
      return answer({ repository: { milestones: { nodes: String(vars.query).toLowerCase() === 'checkout' ? [{ number: 3 }] : [] } } });
    if (query === PROJECTS_Q.of) {
      const parent = vars.number === 21 ? { number: 20, url: `https://github.com/${REPO}/issues/20`, repository: { nameWithOwner: REPO } } : null;
      const milestone = vars.number === 21 || vars.number === 24 ? { number: 3, url: `https://github.com/${REPO}/milestone/3` } : null;
      return answer({ repository: { issue: { parent, milestone } } });
    }

    throw new Error('consulta inesperada');
  };

  // The REST lists an import reads whole: a milestone's come with its pull requests.
  const rest = (n: number, repo = REPO) => ({ number: n, title: `Issue ${n}`, html_url: `https://github.com/${repo}/issues/${n}` });
  const paginate = async (path: string) =>
    path.endsWith('/issues/20/sub_issues')
      ? [rest(21), rest(7, 'northwind/api')]
      : path.includes('milestone=3&state=all')
        ? [rest(24), { ...rest(41), pull_request: {} }]
        : [];
  const toWork = (repo: { fullName: string }, issue: { number: number }) => ({ key: `${repo.fullName}#${issue.number}` }) as never;

  return new GithubProjects({ connectionId: 'conn-gh', client: { graphql, paginate } as never, repos: [repoOf(REPO)], toWork });
}

describe('GitHub projects', () => {
  it('reads a parent issue with its sub-issues: closed as not planned is not done', async () => {
    // Arrange
    const projects = setup();

    // Act
    const parent = await projects.get({ connectionId: 'conn-gh', kind: 'project', id: `${REPO}#20` });

    // Assert
    expect(parent).toMatchObject({ kind: 'parent', key: `${REPO}#20`, title: 'Checkout en un paso', open: true });
    expect(parent.children.map((c) => [c.key, c.done, c.open])).toEqual([
      [`${REPO}#21`, true, false],
      [`${REPO}#22`, false, true],
      [`${REPO}#23`, false, false],
    ]);
    expect(parent.children[1]!.changes).toEqual([{ url: `https://github.com/${REPO}/pull/41`, number: 41, state: 'draft', author: 'beto' }]);
  });

  it('finds a parent by its number or link, and a milestone by its name or link; an issue without sub-issues is none', async () => {
    // Arrange
    const projects = setup();

    // Act
    const byNumber = await projects.search('#20');
    const byIssueLink = await projects.search(`https://github.com/${REPO}/issues/20`);
    const byName = await projects.search('Checkout');
    const byMilestoneLink = await projects.search(`https://github.com/${REPO}/milestone/3`);
    const lone = await projects.search('#22');

    // Assert
    expect(byNumber.map((p) => p.ref.id)).toEqual([`${REPO}#20`]);
    expect(byIssueLink.map((p) => p.ref.id)).toEqual([`${REPO}#20`]);
    expect(byName.map((p) => [p.kind, p.ref.id, p.key])).toEqual([['milestone', `${REPO}/milestone/3`, null]]);
    expect(byMilestoneLink.map((p) => p.ref.id)).toEqual([`${REPO}/milestone/3`]);
    expect(lone).toEqual([]);
  });

  it('gives all of its issues to import: each in its own repo, without the pull requests a milestone lists', async () => {
    // Arrange
    const projects = setup();
    const ref = (id: string) => ({ connectionId: 'conn-gh', kind: 'project' as const, id });

    // Act
    const parent = await projects.works(ref(`${REPO}#20`));
    const milestone = await projects.works(ref(`${REPO}/milestone/3`));

    // Assert
    expect(parent.map((w) => w.key)).toEqual([`${REPO}#21`, 'northwind/api#7']);
    expect(milestone.map((w) => w.key)).toEqual([`${REPO}#24`]);
  });

  it('tells the one an issue is in: its parent first, then its milestone', async () => {
    // Arrange
    const projects = setup();
    const work = (n: number) => ({ connectionId: 'conn-gh', kind: 'work', id: `${REPO}#${n}` });

    // Act
    const both = await projects.of(work(21));
    const milestone = await projects.of(work(24));
    const none = await projects.of(work(25));

    // Assert
    expect(both?.id).toBe(`${REPO}#20`);
    expect(milestone?.id).toBe(`${REPO}/milestone/3`);
    expect(none).toBeNull();
  });

  it('says which others block each one, of a parent issue and of a milestone', async () => {
    // Arrange
    const projects = setup();
    const ref = (id: string) => ({ connectionId: 'conn-gh', kind: 'project' as const, id });

    // Act
    const parent = await projects.blockers(ref(`${REPO}#20`));
    const milestone = await projects.blockers(ref(`${REPO}/milestone/3`));

    // Assert
    expect(parent).toEqual([{ work: `${REPO}#22`, needs: 'northwind/api#7' }]);
    expect(milestone).toEqual(parent);
  });
});
