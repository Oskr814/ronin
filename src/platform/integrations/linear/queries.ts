// The GraphQL of the issues role on Linear (issues.ts): what it reads of an
// issue, a comment and a team's planning, and each named operation, which
// is how the simulator (simulator.ts) answers it.

export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | 'duplicate';

export interface LinearState {
  id: string;
  name: string;
  type: LinearStateType;
  position: number;
}

export interface LinearIssueNode {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  creator: { id: string; name: string } | null;
  state: { id: string; name: string; type: LinearStateType };
  assignee: { id: string; name: string } | null;
  labels: { nodes: Array<{ id: string; name: string }> };
  cycle?: { id: string } | null;
}

export interface LinearCommentNode {
  id: string;
  body: string;
  url: string;
  createdAt: string;
  user: { name: string } | null;
}

export const ISSUE_FIELDS =
  'id identifier title description url createdAt updatedAt creator { id name } state { id name type } assignee { id name } labels { nodes { id name } } cycle { id }';

export interface LinearPlanningNodes {
  projects: {
    nodes: Array<{
      id: string;
      name: string;
      description: string | null;
      content: string | null;
      url: string;
      status: { name: string; type: string } | null;
      lead: { name: string } | null;
    }>;
  };
  cycles: { nodes: Array<{ id: string; number: number; name: string | null; startsAt: string; endsAt: string; isActive: boolean }> };
  members: { nodes: Array<{ id: string; name: string; active: boolean }> };
}

export const Q = {
  issue: `query RoninIssue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`,
  changed: `query RoninChanged($team: ID!, $since: DateTimeOrDuration!, $first: Int!, $after: String) {
    issues(filter: { team: { id: { eq: $team } }, updatedAt: { gte: $since } }, orderBy: updatedAt, first: $first, after: $after, includeArchived: false) {
      nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
  team: 'query RoninTeam($team: String!) { team(id: $team) { states { nodes { id name type position } } labels { nodes { id name } } } }',
  update: 'mutation RoninUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }',
  comments: 'query RoninComments($id: String!) { issue(id: $id) { comments(first: 250) { nodes { id body url createdAt user { name } } } } }',
  comment: 'mutation RoninComment($input: CommentCreateInput!) { commentCreate(input: $input) { comment { id url } } }',
  label: 'mutation RoninLabel($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { issueLabel { id name } } }',
  open: `query RoninOpen($team: ID!, $first: Int!) {
    issues(filter: { team: { id: { eq: $team } }, state: { type: { nin: ["completed", "canceled", "duplicate"] } } }, orderBy: updatedAt, first: $first, includeArchived: false) {
      nodes { ${ISSUE_FIELDS} } } }`,
  assigned: `query RoninAssigned($team: ID!, $first: Int!) {
    issues(filter: { team: { id: { eq: $team } }, assignee: { isMe: { eq: true } }, state: { type: { nin: ["completed", "canceled", "duplicate"] } } }, orderBy: updatedAt, first: $first, includeArchived: false) {
      nodes { ${ISSUE_FIELDS} } } }`,
  search: `query RoninSearch($team: String!, $term: String!, $first: Int!) {
    searchIssues(term: $term, teamId: $team, first: $first, includeArchived: false) { nodes { ${ISSUE_FIELDS} team { id } } } }`,
  byKey: `query RoninByKey($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} team { id } } }`,
  find: `query RoninFind($team: ID!, $marker: String!) {
    issues(filter: { team: { id: { eq: $team } }, description: { contains: $marker } }, first: 1, includeArchived: true) { nodes { ${ISSUE_FIELDS} } } }`,
  create: `mutation RoninCreate($input: IssueCreateInput!) { issueCreate(input: $input) { issue { ${ISSUE_FIELDS} } } }`,
  upload: `mutation RoninUpload($contentType: String!, $filename: String!, $size: Int!) {
    fileUpload(contentType: $contentType, filename: $filename, size: $size) { success uploadFile { uploadUrl assetUrl headers { key value } } } }`,
  planning: `query RoninPlanning($team: String!) { team(id: $team) {
    projects(first: 150) { nodes { id name description content url status { name type } lead { name } } }
    cycles(first: 4, filter: { isPast: { eq: false } }, orderBy: createdAt) { nodes { id number name startsAt endsAt isActive } }
    members(first: 100) { nodes { id name active } } } }`,
  statuses: 'query RoninProjectStatuses { projectStatuses { nodes { id type position } } }',
  project: 'mutation RoninProjectCreate($input: ProjectCreateInput!) { projectCreate(input: $input) { success project { id url } } }',
  projectUpdate: 'mutation RoninProjectUpdate($id: String!, $input: ProjectUpdateInput!) { projectUpdate(id: $id, input: $input) { success } }',
  attach:
    'mutation RoninAttach($issueId: String!, $url: String!, $title: String!) { attachmentLinkURL(issueId: $issueId, url: $url, title: $title) { success } }',
  attachments: 'query RoninAttachments($id: String!) { issue(id: $id) { attachments(first: 100) { nodes { url } } } }',
};
