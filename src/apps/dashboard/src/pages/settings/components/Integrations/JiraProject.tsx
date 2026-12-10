import { useEffect, useId, useState } from 'react';

type Project = { key: string; name: string };

const labelOf = (p: Project) => `${p.name} (${p.key})`;

// The workspace's JIRA project: a text field with the browser's own list
// (a datalist), so a site with hundreds of projects is found by typing part
// of its name or key, not by scrolling a select.
export function JiraProject({ projects, value, onChoose }: { projects: Project[]; value: string | null; onChoose: (key: string) => void }) {
  const list = useId();
  const current = projects.find((p) => p.key === value);
  const [text, setText] = useState(current ? labelOf(current) : '');

  useEffect(() => setText(current ? labelOf(current) : ''), [current?.key, current?.name]);

  // A whole option, as the list writes it, or a project's exact key.
  const match = (raw: string) => {
    const typed = raw.trim();
    if (!typed) return null;

    return projects.find((p) => labelOf(p) === typed) ?? projects.find((p) => p.key.toLowerCase() === typed.toLowerCase()) ?? null;
  };
  const choose = (project: Project) => {
    setText(labelOf(project));
    if (project.key !== value) onChoose(project.key);
  };
  const settle = () => {
    const project = match(text);
    if (project) return choose(project);

    setText(current ? labelOf(current) : '');
  };

  return (
    <>
      <input
        className="aj-in"
        type="text"
        list={list}
        autoComplete="off"
        spellCheck={false}
        placeholder="Nombre o clave"
        aria-label="Proyecto de JIRA"
        data-intjiraproject
        value={text}
        onFocus={(event) => event.target.select()}
        onChange={(event) => {
          setText(event.target.value);
          // Picked from the list: the whole option arrives at once.
          const picked = projects.find((p) => labelOf(p) === event.target.value);
          if (picked) choose(picked);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') settle();
          if (event.key === 'Escape') setText(current ? labelOf(current) : '');
        }}
        onBlur={settle}
      />
      <datalist id={list}>
        {projects.map((p) => (
          <option key={p.key} value={labelOf(p)} />
        ))}
      </datalist>
    </>
  );
}
