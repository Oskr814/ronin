import { useEffect, useRef } from 'react';
import { ASK_ID, type SpecQuestion } from './openQuestions.js';

// Over the box, while ronin's open questions are out of sight (#1219): what
// waits for an answer, and a click to it. It takes no room and only toggles
// a class: the conversation isn't drawn again as it scrolls.
export function AskPill({ questions }: { questions: SpecQuestion[] }) {
  const pill = useRef<HTMLButtonElement>(null);
  const many = questions.length > 1;
  useEffect(() => {
    const ask = document.getElementById(ASK_ID);
    const el = pill.current;
    if (!ask || !el || typeof IntersectionObserver === 'undefined') return;

    // The box covers the foot of the conversation: what's under it isn't in sight.
    const root = ask.closest<HTMLElement>('.ctx-scroll');
    const seen = new IntersectionObserver(([e]) => el.classList.toggle('shown', e ? !e.isIntersecting : false), { root, rootMargin: '0px 0px -140px 0px' });
    seen.observe(ask);

    return () => seen.disconnect();
  }, [questions]);
  if (!questions.length) return null;

  return (
    <button
      type="button"
      ref={pill}
      className="ask-pill"
      title={many ? 'Ir a las preguntas' : 'Ir a la pregunta'}
      onClick={() => document.getElementById(ASK_ID)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}
    >
      <span className="dot" aria-hidden="true" />
      <b>Te toca responder</b>
      <span className="t">{many ? `${questions.length} preguntas` : questions[0]!.text}</span>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 5v14M5 12l7 7 7-7" />
      </svg>
    </button>
  );
}
