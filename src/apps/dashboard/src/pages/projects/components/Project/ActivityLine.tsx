import type { Activity } from './model.js';

// What goes on with an issue's work, with its dot.
export const ActivityLine = ({ at }: { at: Activity }) => (
  <span className="pline">
    <span className={`dot ${at.dot}`} />
    {at.text}
  </span>
);
