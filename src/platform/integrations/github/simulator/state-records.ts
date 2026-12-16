import { createHash } from 'node:crypto';
import { FakeClock } from '@platform/integrations/fakes/common.js';
import { SimGit } from './git.js';
import {
  SimHttpError,
  validationFailed,
  type SimAutoCheck,
  type SimComment,
  type SimProtection,
  type SimPull,
  type SimRepo,
  type SimRequest,
  type SimReviewComment,
  type SimItem,
  type SimUser,
  type SimulatorOptions,
} from './state-types.js';

// The simulated GitHub's records (#501, S3 step 1): the clock and ids, users
// with their tokens, repos with branches, issues and pull requests with their
// comments. GithubSimulator (state.ts) adds the reviews, checks, merge and faults.
export class SimRecords {
  readonly clock: FakeClock;
  readonly rateLimit: number;
  readonly repos = new Map<string, SimRepo>();
  readonly requests: SimRequest[] = [];
  // The code, in bare repos, when started with gitRoot.
  readonly git: SimGit | null;
  readonly autoCheck: SimAutoCheck | null;
  private readonly users = new Map<string, SimUser>();
  private readonly tokens = new Map<string, SimUser>();
  private nextId = 1000;

  constructor(opts: SimulatorOptions = {}) {
    this.clock = opts.clock ?? new FakeClock();
    this.rateLimit = opts.rateLimit ?? 5000;
    this.git = opts.gitRoot ? new SimGit(opts.gitRoot) : null;
    this.autoCheck = this.git ? (opts.autoCheck === undefined ? { name: 'ci', conclusion: 'success' } : opts.autoCheck) : null;
  }

  // Now, in whole seconds like GitHub's timestamps.
  now(): Date {
    const ms = this.clock.now().getTime();

    return new Date(ms - (ms % 1000));
  }

  advance(ms: number): void {
    this.clock.advance(ms);
  }

  id(): number {
    this.nextId += 1;

    return this.nextId;
  }

  // ── Users and tokens ──

  addUser(login: string, opts: { token?: string; type?: SimUser['type']; permission?: SimUser['permission'] } = {}): { user: SimUser; token: string } {
    const id = this.id();
    const user: SimUser = { id, nodeId: `U_${id}`, login, type: opts.type ?? 'User', permission: opts.permission ?? 'write' };
    const token = opts.token ?? `ghp_sim_${login.replace(/\W/g, '')}_${id}`;

    this.users.set(login, user);
    this.tokens.set(token, user);

    return { user, token };
  }

  userOfToken(token: string | null): SimUser | null {
    return token ? (this.tokens.get(token) ?? null) : null;
  }

  user(login: string): SimUser {
    const user = this.users.get(login);
    if (!user) throw new Error(`simulador: no hay un usuario ${login}`);

    return user;
  }

  findUser(login: string): SimUser | null {
    return this.users.get(login) ?? null;
  }

  // ── Repos and branches ──

  // In git mode, its bare repo starts with the files on the default branch.
  addRepo(fullName: string, opts: { defaultBranch?: string; allowAutoMerge?: boolean; workflows?: string[]; files?: Record<string, string> } = {}): SimRepo {
    if (opts.files && !this.git) throw new Error('simulador: los archivos de un repositorio piden gitRoot');

    const [owner = '', name = ''] = fullName.split('/');
    const id = this.id();
    const repo: SimRepo = {
      id,
      nodeId: `R_${id}`,
      fullName,
      owner,
      name,
      defaultBranch: opts.defaultBranch ?? 'main',
      allowAutoMerge: opts.allowAutoMerge ?? true,
      branches: new Map(),
      items: new Map(),
      nextNumber: 1,
      statuses: new Map(),
      checkRuns: new Map(),
      protection: new Map(),
      shas: new Set(),
      workflows: opts.workflows ?? ['.github/workflows/ci.yml'],
      gitDir: this.git?.dirOf(fullName) ?? null,
    };

    this.repos.set(fullName, repo);

    if (this.git) {
      this.git.init(fullName, repo.defaultBranch, opts.files ?? { 'README.md': `# ${name}\n` });
      this.syncRefs(fullName);
    } else {
      this.push(fullName, repo.defaultBranch);
    }

    return repo;
  }

  repo(fullName: string): SimRepo {
    const repo = this.repos.get(fullName);
    if (!repo) throw new SimHttpError(404, 'Not Found');

    return repo;
  }

  // A commit on the branch, creating it; open pull requests from it move
  // their head. Returns the new sha. In git mode, a real commit that adds an
  // empty file, for whoever only wants a new sha.
  push(fullName: string, branch: string): string {
    const repo = this.repo(fullName);

    if (this.git) {
      const n = this.id();
      const sha = this.git.commit(fullName, branch, { [`.sim/push-${n}`]: '' }, `Push ${n}`);
      this.syncRefs(fullName);

      return sha;
    }

    const sha = this.newSha(repo, branch);
    this.moveBranch(repo, branch, sha);

    return sha;
  }

  // Reads the branches of the bare repo again (after a push over HTTP, or a
  // commit of SimGit's): each branch that changed moves its open pull
  // requests' head, and the CI marks the autoCheck on the new head.
  syncRefs(fullName: string): void {
    const repo = this.repo(fullName);
    if (!this.git) return;

    const refs = this.git.refs(fullName);

    for (const branch of [...repo.branches.keys()]) if (!refs.has(branch)) repo.branches.delete(branch);

    for (const [branch, sha] of refs) {
      if (repo.branches.get(branch) === sha) continue;

      repo.shas.add(sha);
      this.moveBranch(repo, branch, sha);
      this.pushed(fullName, sha);
    }
  }

  // What the CI does with a new head; GithubSimulator marks the autoCheck.
  protected pushed(_fullName: string, _sha: string): void {}

  private moveBranch(repo: SimRepo, branch: string, sha: string): void {
    repo.branches.set(branch, sha);

    for (const item of repo.items.values()) {
      if (item.pull && item.state === 'open' && item.pull.head === branch) {
        item.pull.headSha = sha;
        this.touch(item);
      }
    }
  }

  // Branch rules of the base: approvals and checks required to merge.
  protect(fullName: string, branch: string, protection: Partial<SimProtection>): void {
    this.repo(fullName).protection.set(branch, { requiredApprovals: protection.requiredApprovals ?? 0, requiredChecks: protection.requiredChecks ?? [] });
  }

  protected newSha(repo: SimRepo, salt: string): string {
    const sha = createHash('sha1').update(`${repo.fullName}:${salt}:${this.id()}`).digest('hex');
    repo.shas.add(sha);

    return sha;
  }

  // ── Issues and pull requests ──

  item(fullName: string, number: number): SimItem {
    const item = this.repo(fullName).items.get(number);
    if (!item) throw new SimHttpError(404, 'Not Found');

    return item;
  }

  pull(fullName: string, number: number): SimItem & { pull: SimPull } {
    const item = this.item(fullName, number);
    if (!item.pull) throw new SimHttpError(404, 'Not Found');

    return item as SimItem & { pull: SimPull };
  }

  pullsOf(fullName: string, branch: string): SimItem[] {
    return [...this.repo(fullName).items.values()].filter((i) => i.pull?.head === branch);
  }

  itemByNodeId(nodeId: string): SimItem | null {
    for (const repo of this.repos.values()) {
      for (const item of repo.items.values()) if (item.nodeId === nodeId) return item;
    }

    return null;
  }

  touch(item: SimItem): void {
    item.updatedAt = this.now();
  }

  private newItem(fullName: string, by: SimUser, title: string, body: string, pull: SimPull | null): SimItem {
    const repo = this.repo(fullName);
    const id = this.id();
    const number = repo.nextNumber++;
    const now = this.now();
    const item: SimItem = {
      repo: fullName,
      number,
      id,
      nodeId: `${pull ? 'PR' : 'I'}_${id}`,
      title,
      body,
      user: by,
      state: 'open',
      stateReason: null,
      labels: [],
      assignees: [],
      comments: [],
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      pull,
    };

    repo.items.set(number, item);

    return item;
  }

  // A person opens an issue in GitHub.
  createIssue(fullName: string, input: { title: string; body?: string; by?: string; labels?: string[]; assignees?: string[] }): SimItem {
    const by = this.user(input.by ?? this.firstUser());
    const item = this.newItem(fullName, by, input.title, input.body ?? '', null);

    item.labels = [...(input.labels ?? [])];
    item.assignees = (input.assignees ?? []).map((l) => this.user(l));

    return item;
  }

  // As POST /pulls: the head has to exist, and have no other open pull request.
  createPull(fullName: string, by: SimUser, input: { title: string; head: string; base: string; body?: string; draft?: boolean }): SimItem {
    const repo = this.repo(fullName);
    const head = input.head.includes(':') ? input.head.split(':')[1]! : input.head;
    const headSha = repo.branches.get(head);

    if (!input.title) throw validationFailed([{ resource: 'PullRequest', field: 'title', code: 'missing_field' }]);
    if (!headSha) throw validationFailed([{ resource: 'PullRequest', field: 'head', code: 'invalid' }]);
    if (!repo.branches.has(input.base)) throw validationFailed([{ resource: 'PullRequest', field: 'base', code: 'invalid' }]);
    if (this.openPullOf(repo, head)) {
      throw validationFailed([{ resource: 'PullRequest', code: 'custom', message: `A pull request already exists for ${repo.owner}:${head}.` }]);
    }

    const pull: SimPull = {
      head,
      headSha,
      base: input.base,
      draft: input.draft ?? false,
      merged: false,
      mergedAt: null,
      mergedBy: null,
      mergeCommitSha: null,
      mergeable: true,
      autoMerge: null,
      reviews: [],
      reviewComments: [],
    };

    return this.newItem(fullName, by, input.title, input.body ?? '', pull);
  }

  protected openPullOf(repo: SimRepo, head: string): SimItem | undefined {
    return [...repo.items.values()].find((i) => i.pull?.head === head && i.state === 'open');
  }

  // A person edits the issue or pull request in GitHub (or the API does).
  // Bumps updated_at only when something changed.
  edit(item: SimItem, patch: { title?: string; body?: string; base?: string }): void {
    let changed = false;

    if (patch.title !== undefined && patch.title !== item.title) {
      item.title = patch.title;
      changed = true;
    }
    if (patch.body !== undefined && patch.body !== item.body) {
      item.body = patch.body;
      changed = true;
    }
    if (patch.base !== undefined && item.pull && patch.base !== item.pull.base) {
      if (!this.repo(item.repo).branches.has(patch.base)) throw validationFailed([{ resource: 'PullRequest', field: 'base', code: 'invalid' }]);

      item.pull.base = patch.base;
      changed = true;
    }

    if (changed) this.touch(item);
  }

  close(item: SimItem, reason: 'completed' | 'not_planned' | null = 'completed'): void {
    if (item.state === 'closed' && (item.pull || item.stateReason === reason)) return;

    item.state = 'closed';
    item.stateReason = item.pull ? null : reason;
    item.closedAt = this.now();
    if (item.pull) item.pull.autoMerge = null;
    this.touch(item);
  }

  reopen(item: SimItem): void {
    if (item.state === 'open') return;
    if (item.pull?.merged) throw validationFailed([{ resource: 'PullRequest', code: 'custom', message: 'Cannot reopen a merged pull request' }]);
    if (item.pull && this.openPullOf(this.repo(item.repo), item.pull.head)) {
      throw validationFailed([{ resource: 'PullRequest', code: 'custom', message: `A pull request already exists for ${item.pull.head}.` }]);
    }

    item.state = 'open';
    item.stateReason = item.pull ? null : 'reopened';
    item.closedAt = null;
    this.touch(item);
  }

  setLabels(item: SimItem, labels: string[]): void {
    const next = [...new Set(labels)];
    if (next.join('\n') === item.labels.join('\n')) return;

    item.labels = next;
    this.touch(item);
  }

  setAssignees(item: SimItem, logins: string[]): void {
    // Like GitHub: logins that can't be assigned (nobody's, an app's bot)
    // are left out without an error.
    const next = [...new Set(logins)].map((l) => this.findUser(l)).filter((u): u is SimUser => u !== null && u.type !== 'Bot');
    if (next.map((u) => u.login).join('\n') === item.assignees.map((u) => u.login).join('\n')) return;

    item.assignees = next;
    this.touch(item);
  }

  comment(item: SimItem, by: SimUser, body: string): SimComment {
    const id = this.id();
    const now = this.now();
    const comment: SimComment = { id, nodeId: `IC_${id}`, body, user: by, createdAt: now, updatedAt: now };

    item.comments.push(comment);
    this.touch(item);

    return comment;
  }

  // A comment on a line of the diff, on a commit of the pull request.
  reviewComment(
    item: SimItem & { pull: SimPull },
    by: SimUser,
    input: { body: string; path: string; line: number; side?: 'LEFT' | 'RIGHT'; commitId: string },
  ): SimReviewComment {
    if (!this.repo(item.repo).shas.has(input.commitId)) throw validationFailed([{ resource: 'PullRequestReviewComment', field: 'commit_id', code: 'invalid' }]);
    if (!input.path || !(input.line > 0)) throw validationFailed([{ resource: 'PullRequestReviewComment', field: 'line', code: 'invalid' }]);

    const id = this.id();
    const now = this.now();
    const comment: SimReviewComment = {
      id,
      nodeId: `PRRC_${id}`,
      body: input.body,
      user: by,
      createdAt: now,
      updatedAt: now,
      path: input.path,
      line: input.line,
      side: input.side ?? 'RIGHT',
      commitId: input.commitId,
    };

    item.pull.reviewComments.push(comment);
    this.touch(item);

    return comment;
  }

  protected firstUser(): string {
    const first = this.users.keys().next();
    if (first.done) throw new Error('simulador: no hay usuarios');

    return first.value;
  }
}
