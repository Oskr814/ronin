import { pairsOf } from '@ui/components/Compare.js';
import { imagePath, type Detail, type Message } from '@apps/dashboard/src/pages/requests/model.js';
import { Pairs } from '../Pairs.js';
import { useActions } from './actions.js';

export function Thumbs({ d, m }: { d: Detail; m: Message }) {
  const actions = useActions();
  if (!m.images.length) return null;
  // A prototype's or a reproduction's: in pairs, to compare (#407).
  const pairs = pairsOf(m, (file) => imagePath(d.number, file));
  if (pairs) return <Pairs pairs={pairs} />;
  return (
    <div className="pd-thumbs">
      {m.images.map((file, i) => (
        <figure key={file}>
          <button onClick={() => actions.zoom(file)}>
            <img src={imagePath(d.number, file)} alt={m.captions?.[i] ?? 'Imagen'} loading="lazy" />
          </button>
          {m.captions?.[i] && <figcaption>{m.captions[i].split(':')[0]}</figcaption>}
        </figure>
      ))}
    </div>
  );
}
