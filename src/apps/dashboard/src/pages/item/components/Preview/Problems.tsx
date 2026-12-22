import { useMarkdown } from '@apps/dashboard/src/shell/hooks.js';
import { crashText, type Crash, type PreviewDetail } from './model.js';

// What doesn't work in a preview that's up: what its check found when it
// came up, and the services that went down since.
export function Problems({ repo, sha, check, crashed }: { repo: string; sha: string; check: PreviewDetail['check']; crashed: Crash[] | undefined }) {
  const markdown = useMarkdown();
  if (!check && !crashed?.length) return null;

  const lines = [...(check?.problems ?? []), ...(crashed ?? []).map(crashText)];
  const list = (items: string[]) => (
    <div className="md" dangerouslySetInnerHTML={{ __html: markdown.html(items.map((line) => `- ${line}`).join('\n'), repo) }} />
  );

  return (
    <section>
      <h2 className="pvt-h">Lo que no funciona</h2>
      <div className="pvt-card pvt-data">
        {list(lines)}
        {check?.sha && check.sha !== sha && (
          <p className="m">
            Se comprobó en <code>{check.sha.slice(0, 7)}</code>, no en los commits que siguieron.
          </p>
        )}
        {check?.diagnosis && <p className="m">No es por cómo se levanta: {check.diagnosis}</p>}
        {check?.tried?.length ? (
          <>
            <p className="m">ronin intentó ajustar cómo levantarla, sin éxito:</p>
            {list(check.tried)}
          </>
        ) : null}
      </div>
    </section>
  );
}
