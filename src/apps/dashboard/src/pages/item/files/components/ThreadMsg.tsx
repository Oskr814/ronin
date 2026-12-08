import type { ReactNode } from 'react';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';

// One message of a thread (.dthread), as in a review's: the avatar, who and
// when, and what they said. `login` null is ronin, with its mark. While
// ronin works on it, what it's doing goes where the time will go.
export function ThreadMsg({ login, at, busy, children }: { login: string | null; at?: string | null; busy?: string; children?: ReactNode }) {
  return (
    <div className="tc">
      {login === null ? <img className="av" src="/favicon.svg" alt="" /> : <Avatar login={login} />}
      <div>
        <header>
          <b>{login ?? 'ronin'}</b>
          {busy ? (
            <>
              <span className="dot live" aria-hidden="true" />
              <span className="m">{busy}</span>
            </>
          ) : (
            at && <span className="m">{when(at)}</span>
          )}
        </header>
        {children}
      </div>
    </div>
  );
}
