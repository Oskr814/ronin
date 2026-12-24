import { webUrl } from '@ui/web-url.js';

// A check by its name, which opens it where it ran when it has a link.
export function CheckName({ check }: { check: { name: string; url?: string } }) {
  const url = webUrl(check.url);
  if (!url) return <span>{check.name}</span>;

  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {check.name} ↗
    </a>
  );
}

// The checks a work blocked on, in a line under its reason.
export function FailingChecks({ checks }: { checks: Array<{ name: string; url?: string }> }) {
  return (
    <span className="failing">
      {checks.length === 1 ? 'Falla' : 'Fallan'}:
      {checks.map((check, i) => (
        <CheckName key={i} check={check} />
      ))}
    </span>
  );
}
