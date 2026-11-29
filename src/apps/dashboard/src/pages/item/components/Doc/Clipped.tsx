import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { useExpanded } from './useExpanded.js';

// Past this, a body is shown cut, with "Ver todo" (ronin's external review summary runs long).
const CLIP_CHARS = 1800;

export function Clipped({ id, text, repo }: { id: string; text: string; repo: string }) {
  const [open, set] = useExpanded();
  if (text.length <= CLIP_CHARS) return <Md text={text} repo={repo} />;
  return (
    <>
      <Md text={text} repo={repo} className={`md${open.has(id) ? '' : ' clip'}`} />
      <button className="link more" onClick={() => set(id, !open.has(id))}>
        {open.has(id) ? 'Ver menos' : 'Ver todo'}
      </button>
    </>
  );
}
