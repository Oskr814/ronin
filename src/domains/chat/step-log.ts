// An answer's steps as it goes: saved at most every SAVE_MS, so the page is
// never far behind and the bus isn't flooded. The last ones go with the answer.

const SAVE_MS = 1_000;

export class StepLog {
  readonly lines: string[] = [];
  private savedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly save: (lines: string[]) => Promise<void>) {}

  add(line: string): void {
    if (this.lines.at(-1) === line) return;
    this.lines.push(line);
    this.timer ??= setTimeout(() => this.flush(), Math.max(0, SAVE_MS - (Date.now() - this.savedAt)));
  }

  end(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private flush(): void {
    this.timer = null;
    this.savedAt = Date.now();
    void this.save([...this.lines]).catch(() => {});
  }
}
