import type { FindingCard } from '@apps/dashboard/src/pages/item/fichas.js';
import { Shot } from './Shot.js';
import { Thumb } from './Thumb.js';

export function Compare({
  f,
  antes,
  old: wantsOld,
  setAntes,
  toggleOld,
  zoom,
}: {
  f: FindingCard;
  antes: number;
  old: boolean;
  setAntes: (k: number) => void;
  toggleOld: () => void;
  zoom: (only: 'despues' | null) => void;
}) {
  const i = Math.min(antes, Math.max(0, f.antes.length - 1));
  const old = wantsOld && f.previousAfterImage;
  const after = f.despues && (old ? f.previousAfterImage : f.despues);
  const before = f.antes[i];
  if (!before && !after) return null;
  const cls = [f.viewport === 'desktop' ? 'wide' : '', before && after ? '' : 'one'].filter(Boolean).join(' ');
  return (
    <div className="compare">
      <div className="ctop">
        <h3>Antes y después</h3>
        {f.antes.length > 1 && (
          <span className="thumbs">
            {f.antes.map((a, k) => (
              <Thumb key={k} img={a} k={k} pressed={k === i} pick={() => setAntes(k)} />
            ))}
          </span>
        )}
      </div>
      <div className={`pair ${cls}`}>
        {before && (
          <Shot
            img={before}
            label="Antes"
            which="antes"
            extra={
              f.antes.length > 1 ? (
                <span>
                  {i + 1} de {f.antes.length}
                </span>
              ) : undefined
            }
            zoom={() => zoom(null)}
          />
        )}
        {after && (
          <Shot
            img={after}
            label="Después"
            which="despues"
            extra={
              <>
                {old && <span>versión anterior</span>}
                {f.previousAfterImage && (
                  <button className="link tag" onClick={toggleOld}>
                    {old ? 'ver la actual' : 'ver la anterior'}
                  </button>
                )}
              </>
            }
            zoom={() => zoom('despues')}
          />
        )}
      </div>
      {!after && <p className="nodesp">Sin captura del después: ronin consideró que la propuesta se entiende sin ella.</p>}
    </div>
  );
}
