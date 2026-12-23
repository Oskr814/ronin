import { shownText } from './live-text.js';

// What ronin does to answer, in order, for every conversation: each step,
// and what it said before it. What it says is only its text (onText) until
// a step comes after it; the last thing it says is its answer, and isn't
// here. Saved at most every SAVE_MS, so the page is never far behind and the
// bus isn't flooded. The last ones go with the answer.

const SAVE_MS = 1_000;

// A step, in the words the page shows, or something it said between steps.
export type Step = string | { said: string };

// What was said between steps when it was kept apart from them (0100), without its place.
export const saidSteps = (said: string): Step[] =>
  said
    .split(/\n{2,}/)
    .filter((text) => text.trim())
    .map((text) => ({ said: text.trim() }));

export class StepLog {
  readonly lines: Step[];
  private savedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  // The turn's text so far, and from where what it's saying now starts.
  private text = '';
  private from = 0;
  // A step came after that text: what comes next is something else.
  private stepped = false;

  constructor(
    private readonly save: (lines: Step[]) => Promise<void>,
    first: Step[] = [],
  ) {
    this.lines = [...first];
  }

  add(line: string): void {
    this.keep(this.saying());
    this.stepped = true;
    if (this.lines.at(-1) !== line) this.lines.push(line);
    this.timer ??= setTimeout(() => this.flush(), Math.max(0, SAVE_MS - (Date.now() - this.savedAt)));
  }

  // The turn's text so far, all of it: what it's saying now, without what it
  // said before its last step. Null while there's nothing new.
  heard(text: string): string | null {
    if (this.stepped && text.length > this.text.length) {
      this.from = this.text.length;
      this.stepped = false;
    }
    this.text = text;

    return this.stepped ? null : text.slice(this.from).trim() || null;
  }

  // The turn ended with `reply`: what it said right before it, without a step between, is kept too.
  answered(reply: string): void {
    const saying = this.saying().trim();
    const answer = reply.trim();
    if (answer && saying.endsWith(answer)) this.keep(saying.slice(0, -answer.length));
    this.end();
  }

  end(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private saying(): string {
    return this.stepped ? '' : this.text.slice(this.from);
  }

  private keep(text: string): void {
    const said = shownText(text).trim();
    if (said) this.lines.push({ said });
  }

  private flush(): void {
    this.timer = null;
    this.savedAt = Date.now();
    void this.save([...this.lines]).catch(() => {});
  }
}
