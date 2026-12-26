import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { startSpec, useSpec } from '@apps/dashboard/src/lib/spec.js';
import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';
import type { Facts, Kind } from './model.js';
import { askScope } from './scope.js';

// The state of a dev's decision on a request: which one is open, what the
// dev wrote for it, and sending it (or asking for its spec, for a big one).
export function useDecision(d: Detail, item: string | null | undefined, f: Facts) {
  const shell = useShell();
  const session = useSession();
  const w = useWords()(d.repo);
  const queryClient = useQueryClient();
  const { who, big, issue, asks } = f;
  const [open, setOpen] = useState<Kind | null>(null);
  const [reason, setReason] = useState('');
  const [answers, setAnswers] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [approach, setApproach] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spec = useSpec(item ?? '', big && Boolean(item)).data;
  const talking = spec?.session && spec.session.status !== 'closed' ? spec.session : null;
  const apps = (S.snap?.apps as Record<string, string[]> | undefined)?.[d.repo] ?? [];
  // The request's own app, which the person picked, when the repo has it.
  const [app, setApp] = useState(() => (d.app && (apps.includes(d.app) || !apps.length) ? d.app : (apps[0] ?? '')));
  const [start, setStart] = useState('');
  const answered = asks.flatMap((question, i) => (answers[i]?.trim() ? [{ question, answer: answers[i].trim() }] : []));

  const send = async (kind: Kind) => {
    if (sending || (kind === 'decline' && !reason.trim()) || (kind === 'redirect' && !approach.trim())) return;
    setSending(true);
    setError(null);
    try {
      const decided = await ok(
        client.api.requests[':n'].decision.$post({
          param: { n: String(d.number) },
          json: {
            // A big one done directly is approved with a review, without its spec (#1467).
            decision: kind === 'direct' ? 'review' : kind,
            ...(kind === 'decline'
              ? { reason: reason.trim() }
              : kind === 'redirect'
                ? { approach: approach.trim() }
                : { ...(answered.length ? { answers: answered } : {}), ...(note.trim() ? { note: note.trim() } : {}) }),
          },
        }),
      );
      queryClient.setQueryData(['request', d.number], decided);
      void queryClient.invalidateQueries({ queryKey: ['requests'] });
      shell.toast(
        kind === 'decline'
          ? `Cerraste P-${d.number}: ${who} recibe el motivo.`
          : kind === 'redirect'
            ? `La propuesta de P-${d.number} se rehace con tu enfoque; ${who} la ve antes de que vuelva a decidirse.`
            : kind === 'direct'
              ? `P-${d.number} se está haciendo en ${issue}.`
              : kind === 'deploy'
                ? `Aprobaste P-${d.number}: se hace, ${w.change.the} se aprueba a tu nombre y se mergea con el CI en verde.`
                : `Aprobaste P-${d.number}: se hace y ${w.change.the} espera la aprobación de un dev.`,
      );
    } catch (e) {
      setSending(false);
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo: ${(e as Error).message}`);
    }
  };

  const scope = () => askScope(d.number, session.me).catch((e: unknown) => shell.toast(`No se pudo enviar: ${(e as Error).message}`));

  // Its spec, asked for: the conversation opens in its issue.
  const askSpec = async () => {
    if (sending || !item) return;
    setSending(true);
    setError(null);
    try {
      await startSpec(item, { ...(app ? { app } : {}), ...(start.trim() ? { text: start.trim() } : {}) });
      shell.toast(`Listo: el spec se conversa en ${issue}, después de leerlo con el código.`);
      setSending(false);
      setOpen(null);
      shell.openItem(item);
    } catch (e) {
      setSending(false);
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo: ${(e as Error).message}`);
    }
  };

  return {
    open,
    setOpen,
    reason,
    setReason,
    answers,
    setAnswers,
    note,
    setNote,
    approach,
    setApproach,
    sending,
    error,
    talking,
    apps,
    app,
    setApp,
    start,
    setStart,
    answered,
    send,
    askSpec,
    scope,
  };
}

export type Decision = ReturnType<typeof useDecision>;
