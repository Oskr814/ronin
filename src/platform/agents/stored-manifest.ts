import { join } from 'node:path';
import { host } from '../host/host.js';
import { fenceBlock } from './prompts.js';
import { activeRepo } from './repo-context.js';

// The manifest ronin keeps for a repo that can't have one (#925): not in
// the checkout, so the run gets it in its prompt, for whatever it would
// read in ronin.app.json (an app's folder, its seed steps). Nothing when
// the checkout has its own, which wins.
export async function storedManifestLine(dir: string): Promise<string> {
  const text = activeRepo().appManifest?.text;
  if (!text || (await host().fs.exists(join(dir, 'ronin.app.json')))) return '';

  return `This repo has no ronin.app.json: ronin keeps its manifest instead, outside the repo. Wherever you would read ronin.app.json, read this one, and never add it to the repo: ${fenceBlock('MANIFEST', text)}`;
}
