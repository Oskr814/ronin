import type { ReactNode, Ref } from 'react';
import { Thread } from './Thread.js';

// The page of a conversation with ronin (#964): a column of about 760 px in
// the middle, its messages, and the box fixed at its foot. A new one, with
// nothing written yet, starts with the box in the middle under a title and
// the suggestions, which don't move the box when they come or go (#1351);
// with the first message the box goes down. What the conversation shows
// beside it goes in the page's context panel.
export function Conversation({
  label,
  className,
  head,
  children,
  composer,
  start,
  ref,
}: {
  // The messages', for who reads the page aloud.
  label: string;
  className?: string;
  // Above the messages: the conversation's title and state.
  head?: ReactNode;
  children?: ReactNode;
  composer?: ReactNode;
  // Nothing written yet: the title over the box, and what to start with.
  // `mark`: a line of the conversation's own under the title (#1146).
  start?: { title: string; mark?: ReactNode; suggestions?: ReactNode };
  ref?: Ref<HTMLDivElement>;
}) {
  const cls = `cv${start ? ' cv-new' : ''}${className ? ` ${className}` : ''}`;
  if (start) {
    return (
      <section className={cls}>
        {head}
        {/* One place with the title: the box keeps its own (its text, its error) when the first message comes. */}
        <>
          <h2>{start.title}</h2>
          {start.mark}
          {start.suggestions && <div className="spec-chips cv-seeds">{start.suggestions}</div>}
        </>
        {composer}
      </section>
    );
  }

  return (
    <section className={cls}>
      {head}
      <Thread label={label} ref={ref}>
        {children}
      </Thread>
      {composer}
    </section>
  );
}
