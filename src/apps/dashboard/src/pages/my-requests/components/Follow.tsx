import { ok } from '@ui/api-client.js';
import { client, params, type Detail } from '../api.js';
import { useAct } from '../useAct.js';

// To hear by email when another person's request reaches the application (#1467).
export function Follow({ d }: { d: Detail }) {
  const { act, sending, error } = useAct();
  const follow = () => void act(() => ok(client.requests[':n'].follow.$post({ ...params(d.number), json: { on: !d.following } })));

  return (
    <>
      <button type="button" className={`btn-s${d.following ? '' : ' primary'}`} disabled={sending} onClick={follow}>
        {d.following ? 'Dejar de avisarme' : 'Avisarme cuando esté'}
      </button>
      {error && <span className="bad">{error}</span>}
    </>
  );
}
