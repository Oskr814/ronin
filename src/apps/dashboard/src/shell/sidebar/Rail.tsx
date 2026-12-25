import type { ReactNode } from 'react';
import { ProjectIcon, projectItems } from '@apps/dashboard/src/lib/projects.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { AJ_SECTIONS, goHome, openProject, openSettings, repoShort, S, select, toggleRail } from '../state.js';
import { VersionBadge } from '../version/VersionBadge.js';
import { currentWorkspace, initials, workspaceColor } from '../workspace.js';
import { ajSections } from './AjNav.js';
import { ItemMark } from './ItemRow.js';
import { isListed, listedProjects } from './listed.js';
import { quickEntries } from './Quick.js';
import { isSlicePage } from './SliceMark.js';

// The sidebar folded (#1077): the workspace, the pages and the work of each
// repo, as icons with their name in the tooltip. What filters the list
// (Corriendo ahora, En cola, the search) is in the unfolded one.

const UNFOLD = 'Desplegar la barra lateral';

function RailButton({ name, on, go, children }: { name: string; on?: boolean; go(): void; children: ReactNode }) {
  return (
    <button type="button" title={name} aria-label={name} aria-current={on} onClick={go}>
      {children}
    </button>
  );
}

function Pages() {
  return quickEntries()
    .filter((entry) => !entry.filters)
    .map((entry) => (
      <RailButton key={entry.name} name={entry.count ? `${entry.name} (${entry.count})` : entry.name} on={entry.on} go={entry.go}>
        {entry.icon}
      </RailButton>
    ));
}

function Work({ repo }: { repo: string }) {
  const projects = listedProjects();
  const inProject = new Set(projects.flatMap(projectItems));
  const own = projects.filter((p) => p.repo === repo && !p.finished);
  const items = S.snap!.items.filter((item) => item.repo === repo && isListed(item) && !inProject.has(item.id));
  if (!own.length && !items.length) return null;

  return (
    <div className="rail-repo" role="group" aria-label={repoShort(repo)}>
      {own.map((p) => (
        <RailButton
          key={p.id}
          name={p.title}
          on={(S.page === 'proyecto' && S.proj === p.id) || projectItems(p).includes(S.sel ?? '')}
          go={() => openProject(p.id)}
        >
          <ProjectIcon label={capital(p.term.one)} />
        </RailButton>
      ))}
      {items.map((item) => (
        <RailButton
          key={item.id}
          name={item.title}
          on={S.sel === item.id || (item.slices ?? []).some((slice) => isSlicePage(item, slice, S.sel))}
          go={() => void select(item.id)}
        >
          <ItemMark item={item} />
        </RailButton>
      ))}
    </div>
  );
}

// Ajustes has its own, as in the unfolded sidebar.
function Settings() {
  return (
    <>
      <RailButton name="Volver al tablero" go={goHome}>
        <svg viewBox="0 0 24 24">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </RailButton>
      {ajSections().map((sec) => (
        <RailButton key={sec} name={AJ_SECTIONS[sec].name} on={S.aj.sec === sec} go={() => openSettings(sec, null)}>
          <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: AJ_SECTIONS[sec].icon }} />
        </RailButton>
      ))}
    </>
  );
}

export function Rail() {
  const workspace = currentWorkspace() ?? { slug: '', name: 'ronin' };

  return (
    <div className="rail-col">
      <button type="button" title={`${UNFOLD} ([)`} aria-label={`${workspace.name}: ${UNFOLD.toLowerCase()}`} onClick={toggleRail}>
        <VersionBadge>
          <span className="ws-av" style={{ background: workspaceColor(workspace.slug) }} aria-hidden="true">
            {initials(workspace.name)}
          </span>
        </VersionBadge>
      </button>
      <div className="rail-list">
        {S.page === 'ajustes' ? (
          <Settings />
        ) : (
          <>
            <Pages />
            {S.snap!.repos.map((repo) => (
              <Work key={repo} repo={repo} />
            ))}
          </>
        )}
      </div>
      <button type="button" className="rail-open" title={`${UNFOLD} ([)`} aria-label={UNFOLD} aria-keyshortcuts="[" onClick={toggleRail}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
    </div>
  );
}
