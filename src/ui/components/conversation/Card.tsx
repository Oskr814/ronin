import type { HTMLAttributes, ReactNode } from 'react';

// What ronin proposes in a conversation (#964): an action, a prototype, a
// question. Rounded, with its title, what it is, and its buttons at the foot.
export function Card({
  title,
  sub,
  actions,
  children,
  className,
  ...rest
}: { title: ReactNode; sub?: ReactNode; actions?: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, 'title'>) {
  return (
    <div className={`cv-card${className ? ` ${className}` : ''}`} {...rest}>
      <div className="who">
        <b>{title}</b>
        {sub}
      </div>
      {children}
      {actions && <div className="cv-acts">{actions}</div>}
    </div>
  );
}
