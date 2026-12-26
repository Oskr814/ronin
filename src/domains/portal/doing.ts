import { eventHub, type LiveEvent } from '@platform/events/bus.js';

// What ronin is doing with a request asked in the dashboard (#1467), while
// it does it: the worker says it on the bus (turn.ts) and the API keeps the
// last of each request, for its page. In the words of who asked: neither
// files nor code, which aren't theirs to see.

export const DOING_EVENT = 'portal-doing';

const isImage = /\.(png|jpe?g|webp|gif)\b/i;

// An agent's step («Leyó x», or a run's «Read: x») without what it names. Null: nothing to say.
export function plainStep(line: string): string | null {
  if (/^(Leyó|Read:|Miró)/.test(line)) {
    if (/DESIGN\.md/.test(line)) return 'Leyó la guía de diseño';
    if (line.startsWith('Miró') || isImage.test(line)) return 'Miró las capturas';

    return 'Leyó cómo funciona la aplicación';
  }
  if (/^(Buscó|Corrió|Grep:|Glob:|\$ )/.test(line)) return 'Buscó en la aplicación';
  if (/^(Editó|Escribió|Write:|Edit:)/.test(line)) return /prototipo\.html/.test(line) ? 'Armó la página' : 'Preparó la respuesta';
  if (/browser/i.test(line)) return 'Probó en la aplicación';

  return null;
}

const doing = new Map<number, string[]>();

export function noteDoing(event: LiveEvent): void {
  if (event.type !== DOING_EVENT || typeof event.request !== 'number' || !Array.isArray(event.steps)) return;
  if (event.steps.length) doing.set(event.request, event.steps as string[]);
  else doing.delete(event.request);
}

let listening = false;

export function doingOf(n: number): string[] {
  if (!listening) {
    listening = true;
    eventHub()?.subscribe(noteDoing);
  }

  return doing.get(n) ?? [];
}
