import { fenceBlock } from './prompts.js';
import { activeRepo } from './repo-context.js';

// The manifest ronin keeps for the repo (#925): not in the checkout, so the
// run gets it in its prompt, for whatever it would read in ronin.app.json
// (an app's folder, its seed steps). It wins over a ronin.app.json the
// checkout may have, which ronin doesn't read once it keeps its own.
export async function storedManifestLine(_dir: string): Promise<string> {
  const text = activeRepo().appManifest?.text;
  if (!text) return '';

  return `ronin keeps this repo's app manifest itself, outside the repo: it is what ronin brings the apps up with. Wherever you would read ronin.app.json, read this one instead (a ronin.app.json in the checkout, if there is one, is not what ronin uses), and never add it to the repo: ${fenceBlock('MANIFEST', text)}`;
}
