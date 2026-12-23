import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import type { SpecAgent } from '../conversation.js';
import type { SpecOps, SpecPrototype } from '../types.js';
import type { NewSession } from '../store.js';

// What the tests of a spec's conversation share: a session, a fake agent and a fake checkout.

export const REPO = 'northwind/shoppingcart';
export const DIR = 'docs/ronin/specs/2026-11-24-descuentos';

let next = 1;
export const newSession = (over: Partial<NewSession> = {}): NewSession => {
  const n = next++;
  return {
    repo: REPO,
    issue: String(n),
    issueNumber: n,
    issueKey: `${REPO}#${n}`,
    workId: null,
    item: `${REPO}#${n}`,
    appName: 'webapp',
    requestedBy: 'ana-dev',
    branch: `ronin/${n}/spec`,
    specDir: DIR,
    ...over,
  };
};

// An agent that answers what it's told to, and writes what it's told to
// into a checkout of paths.
export class FakeAgent implements SpecAgent {
  busy = false;
  sessionId: string | null = 'agent-session-1';
  asked: string[] = [];
  constructor(
    private readonly answers: Array<{ reply: string; said?: string; ok?: boolean; writes?: string[] }>,
    private readonly files: Set<string>,
  ) {}

  async ask(text: string, onStep: (line: string) => void, hooks: TurnHooks = {}): Promise<TurnResult> {
    this.asked.push(text);
    const a = this.answers.shift() ?? { reply: 'Listo.' };
    if (a.said) hooks.onText?.(a.said);
    onStep('Leyó src/cart.ts');
    hooks.onText?.([a.said, a.reply].filter(Boolean).join('\n\n'));
    for (const path of a.writes ?? []) this.files.add(path);

    return { ok: a.ok ?? true, reply: a.reply, durationMs: 1000, interrupted: false };
  }
}

// The checkout as a set of paths: a photo is the list of them. What it
// pushed and opened, kept to look at.
export type FakeOps = SpecOps & {
  restored: string[];
  pushed: string[];
  opened: Array<{ title: string; body: string }>;
  synced: number;
  // The prototypes asked for, what asking answers, the ones to tell and the last one out (#801).
  asked: Array<{ instruction: string; by: string }>;
  launch: { n: number } | { busy: number } | { noApp: true };
  ended: SpecPrototype[];
  last: SpecPrototype | null;
};

export function fakeOps(files: Set<string>): FakeOps {
  const restored: string[] = [];
  const pushed: string[] = [];
  const opened: Array<{ title: string; body: string }> = [];
  const ops = {
    restored,
    pushed,
    opened,
    synced: 0,
    asked: [] as Array<{ instruction: string; by: string }>,
    launch: { n: 1 } as FakeOps['launch'],
    ended: [] as SpecPrototype[],
    last: null as SpecPrototype | null,
    prototype: async (input: { instruction: string; by: string }) => {
      ops.asked.push(input);
      return ops.launch;
    },
    untold: async () => ops.ended.splice(0),
    untoldAsks: async () => [],
    lastPrototype: async () => ops.last,
    read: async (file: string) =>
      file === 'spec.md'
        ? '# Descuentos por volumen\n\n## El problema\n\nHoy no hay descuentos.\n\nMás texto.\n\n## Decisiones\n\n- ¿Por cliente? → Sí. — ana-dev\n\n## Preguntas abiertas\n\nNinguna.'
        : '',
    exclusive: <T>(fn: () => Promise<T>) => fn(),
    sync: async () => {
      ops.synced++;
    },
    publish: async (message: string) => {
      pushed.push(message);
      return `sha${pushed.length}`;
    },
    review: async () => '[menor] R2 no dice el redondeo.',
    openPr: async (input: { title: string; body: string }) => {
      opened.push(input);
      return { number: 212, url: 'https://github.com/northwind/shoppingcart/pull/212' };
    },
    snapshot: async () => [...files].sort().join('|'),
    changedPaths: async (from: string, to: string) => {
      const a = new Set(from.split('|').filter(Boolean));
      return to.split('|').filter((p) => p && !a.has(p));
    },
    restore: async (_tree: string, paths: string[]) => {
      for (const p of paths) files.delete(p);
      restored.push(...paths);
    },
    draft: async (_tree: string, changedIn: Map<string, number>) =>
      [...files]
        .filter((p) => p.startsWith(`${DIR}/`))
        .map((path) => ({ path, status: 'added', additions: 1, deletions: 0, patch: '', changedIn: changedIn.get(path) ?? null })),
    hand: async (messages: Array<{ attachments: Array<{ path: string; name: string }> }>) =>
      new Map(messages.flatMap((m) => m.attachments.map((a) => [a.path, `/home/spec/${a.name}`] as const))),
  };

  return ops as FakeOps;
}

export const PROTOTYPE: SpecPrototype = {
  n: 1,
  fromN: null,
  version: 0,
  html: null,
  instruction: 'La pestaña Por cliente con el total de catálogos',
  requestedBy: 'ana-dev',
  status: 'done',
  message: 'El total va junto al filtro.',
  summary: 'Agrega el total en CustomersTab.tsx.',
  shots: [
    { kind: 'antes', url: 'https://github.com/northwind/shoppingcart/blob/abc/specs/1/antes-1.png?raw=true', viewport: 'desktop' },
    { kind: 'despues', url: 'https://github.com/northwind/shoppingcart/blob/abc/specs/1/despues-1.png?raw=true', note: 'El total', viewport: 'desktop' },
  ],
  patch: 'diff --git a/x b/x',
  patchUrl: 'https://github.com/northwind/shoppingcart/blob/abc/specs/1/cambio.patch',
  error: null,
  told: false,
  createdAt: new Date().toISOString(),
  endedAt: new Date().toISOString(),
};
