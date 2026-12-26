import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Body } from './Body.js';

// The sections of a PR ronin opens (PR_BODY_SECTIONS in
// platform/agents/prompts.ts, #740), each under its heading; what a person
// may want different stands out, it's what most needs a look. The PRs opened
// before keep the sections they have: the ones of before #740, and the
// questions of before #1450. A body without any
// of them shows as it is.
const PR_SECTIONS = ['Qué entrega', 'Para revisar', 'Fuera de alcance', 'Cómo se verificó'];
const OLDER_SECTIONS = ['Qué se pidió', 'Qué cambió', 'Decisiones propias', 'Preguntas'];
const KNOWN = new Set([...PR_SECTIONS, ...OLDER_SECTIONS]);
const STANDS_OUT = new Set(['Para revisar', 'Decisiones propias', 'Preguntas']);

export function PrBody({ body, repo }: { body: string; repo: string }) {
  const parts = body.split(/^##[ \t]+(.+?)[ \t]*$/m);
  if (!parts.some((part, i) => i % 2 === 1 && KNOWN.has(part))) return <Body body={body} repo={repo} />;
  const sections = [];
  for (let i = 1; i < parts.length; i += 2)
    sections.push(
      <section key={i} className={`psec${STANDS_OUT.has(parts[i]) ? ' decis' : ''}`}>
        <h3>{parts[i]}</h3>
        <Md text={parts[i + 1].trim()} repo={repo} />
      </section>,
    );
  return (
    <>
      {parts[0].trim() ? <Md text={parts[0].trim()} repo={repo} className="md pre" /> : null}
      {sections}
    </>
  );
}
