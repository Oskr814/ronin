// A read kept for `ttl` ms; a failed one isn't kept.
export class Fresh<T> {
  private last: { at: number; value: Promise<T> } | null = null;

  constructor(private readonly ttl: number) {}

  get(read: () => Promise<T>): Promise<T> {
    if (this.last && Date.now() - this.last.at < this.ttl) return this.last.value;

    const value = read();
    const last = { at: Date.now(), value };
    this.last = last;
    value.catch(() => {
      if (this.last === last) this.last = null;
    });

    return value;
  }
}
