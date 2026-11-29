import { Md } from '@apps/dashboard/src/lib/markdown.js';

// A body as GitHub shows it, or that it has none.
export const Body = ({ body, repo }: { body: string; repo: string }) =>
  body.trim() ? (
    <Md text={body} repo={repo} />
  ) : (
    <div className="md">
      <p className="m">Sin descripción.</p>
    </div>
  );
