import type { AdfNode } from './adf.js';

// What the adapter reads of JIRA's REST API (v3): an issue with the fields
// it asks for, a status, a transition, a comment.

export type JiraCategory = 'new' | 'indeterminate' | 'done';

export interface JiraStatus {
  id: string;
  name: string;
  statusCategory: { key: JiraCategory };
}

export interface JiraUser {
  accountId: string;
  displayName?: string;
}

export interface JiraIssueNode {
  id: string;
  key: string;
  fields: {
    summary: string;
    description: AdfNode | null;
    status: JiraStatus;
    assignee: JiraUser | null;
    // Who opened it.
    reporter?: JiraUser | null;
    labels: string[];
    created?: string;
    updated: string;
    project: { key: string };
  };
  // Asked with properties=ronin: the key ronin created it with.
  properties?: { ronin?: { key?: string } };
}

export interface JiraTransition {
  id: string;
  name: string;
  to: JiraStatus;
}

export interface JiraCommentNode {
  id: string;
  body: AdfNode | null;
  author?: JiraUser;
  created: string;
  // With expand=properties.
  properties?: Array<{ key: string; value: { key?: string } }>;
}

export interface JiraSearchPage {
  issues: JiraIssueNode[];
  nextPageToken?: string;
  isLast?: boolean;
}

// The fields every read asks for.
export const FIELDS = 'summary,description,status,assignee,reporter,labels,created,updated,project';
// The issue property and the comment property that keep ronin's key.
export const PROPERTY = 'ronin';
