// A request's fast prototype (#1467) as the person saw it, in a tab: a page
// to look at, without the chat.
export const PrototypeLink = ({ n, round }: { n: number; round: number }) => (
  <a className="more" href={`/api/requests/${n}/prototypes/${round}/page`} target="_blank" rel="noreferrer">
    Ver el prototipo
  </a>
);
