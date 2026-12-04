// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface UpdateApp {
  id: string;
  name: string;
  description?: string;
  // Its folder in the repo, from ronin.app.json: what tells which app a PR touches.
  path?: string;
}

// What kind of change an item is: Novedades marks the fixes.
export type UpdateSection = 'nuevo' | 'correcciones' | 'otros';

export interface UpdateItem {
  title: string;
  text: string;
  // The portal app it's in: its badge, and who hears of it.
  app: string;
  // The PR it came from, if one: what marks a person's request as theirs.
  pr: number | null;
  // Absent in an entry written before the old changelog's format: 'nuevo'.
  section?: UpdateSection;
  // Its screenshots, downloaded from the PR into ronin's data dir: the
  // files' names (updateMediaDir). Absent: none.
  images?: string[];
}

export interface UpdateEntry {
  repo: string;
  tag: string;
  // Being written, written, or the run couldn't (its people still hear of
  // the update, without the summary).
  state: 'writing' | 'ready' | 'failed';
  // How many times it was tried: a failed one is tried once more.
  attempts: number;
  // The update's headline and a paragraph about it: the email's (Novedades
  // shows its items).
  // Absent in an entry written before that format (v1.13.119).
  title?: string;
  description?: string;
  // Before the old changelog's format: a few lines per app.
  summaries?: Record<string, string>;
  items: UpdateItem[];
  // The issues each PR names ("Closes #N", "Parte de #N"): a big request's
  // item is theirs through its issue.
  prIssues: Record<string, number[]>;
  createdAt: string;
  writtenAt?: string;
  error?: string;
}
