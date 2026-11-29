import type { ReactNode } from 'react';

export const Fact = ({ label, value, small }: { label: string; value: ReactNode; small?: ReactNode }) => (
  <div className="mt-fact">
    <div className="l">{label}</div>
    <div className="v">
      {value}
      {small ? (
        <>
          {' '}
          <small>{small}</small>
        </>
      ) : null}
    </div>
  </div>
);
