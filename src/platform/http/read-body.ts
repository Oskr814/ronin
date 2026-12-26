import type { IncomingMessage } from 'node:http';

// A request's body in memory, with a limit on what it takes: its size, how
// long it can take to arrive and, with a budget, what every body being read
// at once adds up to. Whoever can reach a listener chooses all three.

export type BodyRefusal = 408 | 413 | 503;

// Why it wasn't read, as the status to answer with. The rest of the body is
// still on its way: answer with REFUSED_HEADERS, so the connection closes.
export class BodyRefusedError extends Error {
  constructor(readonly status: BodyRefusal) {
    super({ 408: 'el cuerpo tardó demasiado en llegar', 413: 'el cuerpo pesa demasiado', 503: 'hay demasiados cuerpos leyéndose a la vez' }[status]);
    this.name = new.target.name;
  }
}

export const REFUSED_HEADERS = { Connection: 'close' };

// The bytes the bodies being read at once can hold together.
export class BodyBudget {
  private used = 0;

  constructor(private readonly max: number) {}

  take(bytes: number): boolean {
    if (this.used + bytes > this.max) return false;
    this.used += bytes;

    return true;
  }

  release(bytes: number): void {
    this.used -= bytes;
  }
}

export interface BodyLimits {
  max: number;
  timeoutMs?: number;
  budget?: BodyBudget;
}

export async function readCapped(req: IncomingMessage, { max, timeoutMs, budget }: BodyLimits): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > max) throw new BodyRefusedError(413);

  // By hand and not with `for await`: leaving that loop early destroys the
  // socket, and the answer would never go out.
  const source = req[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let size = 0;
  let held = 0;
  let timer: NodeJS.Timeout | undefined;
  const late = timeoutMs
    ? new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new BodyRefusedError(408)), timeoutMs);
      })
    : undefined;
  // It can run out between two chunks, with nobody waiting on it.
  late?.catch(() => {});

  try {
    for (;;) {
      const next = source.next();
      const { done, value } = await (late ? Promise.race([next, late]) : next);
      if (done) break;

      const chunk = value as Buffer;
      size += chunk.length;
      if (size > max) throw new BodyRefusedError(413);

      if (budget) {
        if (!budget.take(chunk.length)) throw new BodyRefusedError(503);
        held += chunk.length;
      }

      chunks.push(chunk);
    }

    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
    budget?.release(held);
  }
}
