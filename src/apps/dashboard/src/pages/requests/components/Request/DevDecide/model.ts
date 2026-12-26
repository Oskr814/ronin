import { firstName, type Detail } from '@apps/dashboard/src/pages/requests/model.js';

export type Kind = 'deploy' | 'review' | 'decline' | 'redirect' | 'spec' | 'direct';

// The scopes of #739, as a dev reads them.
export const SCOPE_NAME: Record<string, string> = { A1: 'menor', A2: 'acotado', A3: 'estructural', A4: 'del equipo' };

export const SENDING: Record<Kind, string> = {
  deploy: 'Aprobando…',
  review: 'Aprobando…',
  decline: 'Cerrando…',
  redirect: 'Enviando…',
  spec: 'Pidiendo…',
  direct: 'Delegando…',
};

// An older prototype has only its free-text summary: one paragraph per
// sentence or two reads better than a wall.
export const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n|(?<=[.;])\s+(?=(?:\(\d+\)|[A-ZÁÉÍÓÚ]))/)
    .map((p) => p.trim())
    .filter(Boolean);

// What the decision reads from a request: what ronin made (the last
// reproduction or prototype), since when it waits, what the person asked,
// its tests and what to decide before approving.
export function facts(d: Detail) {
  const who = firstName(d.person);
  const big = d.status === 'big';
  const issue = d.issue ? `#${d.issue.number}` : (d.work?.key ?? 'su issue');
  const repro = d.bug?.reproductions.at(-1);
  // Approved in words only (#409): no prototype, nor its diff.
  const proto = d.worded ? undefined : d.prototypes.at(-1);
  const made = repro ?? proto;
  const team = made?.team;
  const shown = d.messages.find((m) => m.id === made?.messageId);
  // Since when it waits: the person's approval, or the reproduction.
  // A big one, since it went to the team's issue.
  const since =
    d.activity.entries
      .flatMap((e) =>
        e.type === 'event' && (big ? e.event.kind === 'issue' || e.event.kind === 'work' : e.event.kind === 'decided' || e.event.kind === 'reproduced')
          ? [e.at]
          : [],
      )
      .at(-1) ?? made?.at;
  // What the person asked: their first message, and what they wrote to ronin since.
  const asked = d.messages.filter((m) => m.from === 'person' && m.to !== 'team' && (m.text || m.images.length));
  const tests = [
    ...(repro?.test
      ? [
          {
            ok: repro.test.red && repro.test.green,
            text: `${repro.test.name}: ${repro.test.red ? 'falla sin el arreglo' : 'no falla sin el arreglo'}, ${repro.test.green ? 'pasa con él' : 'no pasa con él'}`,
          },
        ]
      : []),
    ...(team?.tests ?? []),
  ];
  const passed = tests.filter((t) => t.ok).length;
  const failed = tests.length - passed;
  const scope = d.scope;
  // What was left to decide: by the proposal, and by the person, who didn't
  // answer it (#1467). A big one's goes in its issue, for its spec.
  const asks = [...(team?.decide ?? []), ...(big ? [] : (d.undecided ?? []))];

  return { who, big, issue, repro, made, team, shown, since, asked, tests, passed, failed, scope, asks };
}

export type Facts = ReturnType<typeof facts>;
