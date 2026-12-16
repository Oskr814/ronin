import { fenceBlock } from '../prompts.js';
import type { AgentTools } from './setup.js';

// What a run is told about the repo's environment (#1044): ready, so it
// doesn't build it again; or failed, so it doesn't try on its own either.
export function toolsLine(tools: AgentTools | null): string {
  if (!tools) return '';

  if (tools.status === 'ready')
    return `ronin already prepared this repo's environment with the \`agent.setup\` of its app manifest (${tools.steps.join(', ')}): its tools are in your PATH and environment, installed under ${tools.dir}, which is read-only. Use them to run the repo's lint and tests. Don't install languages, compilers or the repo's dependencies yourself; if something you need is still missing, go on without it and say so in your report.`;

  return `ronin tried to prepare this repo's environment with the \`agent.setup\` of its app manifest, and it failed:\n${fenceBlock('SETUP', tools.error ?? '')}\nDon't build that environment yourself (installing a language, compiling native dependencies): do what you can without it, and say in your report what you couldn't run and why.`;
}
