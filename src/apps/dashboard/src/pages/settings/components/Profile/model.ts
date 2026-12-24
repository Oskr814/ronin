// The people of a workspace's tracker (`key`, its slug): its Linear team's, or its JIRA project's.
export interface TrackerPeople {
  key: string;
  name: string;
  repos: string[];
  team: string;
  workspace?: string | null;
  people: Array<{ id: string; name: string }>;
}

// Who the person said they are, by workspace.
export type WhoTheyAre = Record<string, { id: string; name?: string }>;
