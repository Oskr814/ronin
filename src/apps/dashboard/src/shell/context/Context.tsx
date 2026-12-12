import { itemById, S } from '../state.js';
import { ItemCtx } from './ItemCtx.js';
import { ProjectCtx } from './ProjectCtx.js';
import { Runner } from './Runner.js';

// The context column: what's around the item open (GitHub, Linear, why it's
// blocked, its slices, checks, preview and runs), or, with none, the
// runner, the previews and what was read of GitHub and Linear; a tracker's
// project's, its issues (#954). On a phone,
// under the item's page.

export function Context() {
  const item = itemById(S.sel);
  return (
    <aside className="ctx" id="ctx" aria-label="Contexto">
      {item ? <ItemCtx item={item} /> : S.page === 'proyecto' && S.proj ? <ProjectCtx id={S.proj} /> : <Runner />}
    </aside>
  );
}
