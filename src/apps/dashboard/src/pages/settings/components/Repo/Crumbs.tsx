import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { SectionLink } from '@apps/dashboard/src/pages/settings/parts.js';

// Where the repo's page is: in its workspace's GitHub page, or in Repositorios.
export function Crumbs({ repo, workspace, workspaceName }: { repo: string; workspace?: string; workspaceName?: string }) {
  const shell = useShell();

  return workspace ? (
    <div className="aj-crumbs">
      <SectionLink to="workspaces">Workspaces</SectionLink> ›{' '}
      <a
        href={`/ajustes/workspaces/${workspace}`}
        data-ajwsback
        onClick={(event) => {
          event.preventDefault();
          shell.openSettings('workspaces', workspace);
        }}
      >
        {workspaceName}
      </a>{' '}
      ›{' '}
      <a
        href={`/ajustes/workspaces/${workspace}/github`}
        data-ajwscode
        onClick={(event) => {
          event.preventDefault();
          shell.openSettings('workspaces', `${workspace}/github`);
        }}
      >
        GitHub
      </a>{' '}
      › <span>{repo}</span>
    </div>
  ) : (
    <div className="aj-crumbs">
      <SectionLink to="repos">Repositorios</SectionLink> › <span>{repo}</span>
    </div>
  );
}
