import { useShell } from '@apps/dashboard/src/shell/hooks.js';

// A request (P-n) or a change (repo#n), opening its page in the dashboard.
export function CaseLink({ repo, request, pr }: { repo: string; request?: number; pr?: number }) {
  const shell = useShell();
  if (request)
    return (
      <a
        className="link"
        href={`/pedidos/${request}`}
        onClick={(event) => {
          event.preventDefault();
          shell.openRequest(request);
        }}
      >
        P-{request}
      </a>
    );
  if (pr)
    return (
      <a
        className="link"
        href={`/${repo}/pull/${pr}`}
        onClick={(event) => {
          event.preventDefault();
          shell.openItem(`${repo}#${pr}`);
        }}
      >
        #{pr}
      </a>
    );

  return null;
}
