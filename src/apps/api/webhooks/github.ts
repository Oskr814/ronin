// GitHub's webhook deliveries (POST /api/webhooks/github): for the
// event/action combos that actually matter (see events.ts's scopeForEvent),
// starts an event handler right away — its own process (handler.ts) that
// runs only the flows that event can move, for only the issue or PR it's
// about. The cron tick stays as the reconciliation pass. See
// docs/DESIGN.md §14. Served by the ronin server (src/apps/api/main.ts).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { getDb } from '@platform/db/db.js';
import { enqueueEvent } from '../jobs/store.js';
import { EventDebouncer } from './debounce.js';
import { appWebhookSecrets } from '@platform/integrations/registry/identities.js';
import { verifyAnySignature, scopeForEvent, comesInBursts, type EventPayload } from './events.js';
import { applyGithubChange, githubChangeOf } from '@apps/api/dashboard/items/freshness.js';
import { BodyBudget, BodyRefusedError, readCapped, REFUSED_HEADERS } from '@platform/http/read-body.js';
import { log } from '@platform/logger.js';
import type { EventHandlerRequest } from './handler.js';

// The debounce windows (debounce.ts): each one, once it closes, a handler.
const debouncer = new EventDebouncer((repo, scope, receivedAt) => {
  log.info(`webhook: atendiendo ${scope.resources.join(', ')} en ${repo} (${scope.flows.join(', ')})`);
  startHandler({ repo, scope, receivedAt }).catch((error) => {
    // The tick picks the event up anyway, just later.
    log.error('webhook: no se pudo lanzar el handler', error);
  });
});

// A job in the queue that the runner starts (#235, stage 3,
// apps/api/jobs/runner.ts): one already queued for the same issues or PRs
// takes this one's flows instead of a second run being queued (enqueueEvent,
// #370).
async function startHandler(request: EventHandlerRequest): Promise<void> {
  const db = getDb();
  const dedupeKey = `event:${JSON.stringify([request.repo, [...request.scope.resources].sort()])}`;
  const { joined } = await enqueueEvent(db, { repo: request.repo, payload: request, dedupeKey });
  if (joined) log.info(`webhook: ya había uno en cola para ${request.scope.resources.join(', ')}; se le suman ${request.scope.flows.join(', ')}`);
}

// The signature covers the body, so it's read before knowing who sends it:
// GitHub's own maximum, a little more than the 10 s it waits for an answer,
// and a few of the biggest at once.
const BODY = { max: 25 * 1024 * 1024, timeoutMs: 15_000, budget: new BodyBudget(100 * 1024 * 1024) };
const SIGNATURE = /^sha256=[0-9a-f]{64}$/;

export async function handleGithubWebhook(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Without a signature to check, there's nothing to read.
  const signature = req.headers['x-hub-signature-256'];
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) {
    log.info('webhook: sin firma, rechazado');
    res.writeHead(401, REFUSED_HEADERS).end();
    return;
  }

  let rawBody: Buffer;
  try {
    rawBody = await readCapped(req, BODY);
  } catch (error) {
    if (error instanceof BodyRefusedError) {
      log.info(`webhook: rechazado, ${error.message}`);
      res.writeHead(error.status, REFUSED_HEADERS).end();
      return;
    }
    log.error('webhook: fallo leyendo el body', error);
    res.writeHead(400).end();
    return;
  }

  // The repos' webhooks are signed with WEBHOOK_SECRET; the GitHub App's
  // (#610), with the App's own secret.
  if (!verifyAnySignature(rawBody, signature, [config.webhookSecret, config.githubApp.webhookSecret, ...appWebhookSecrets()])) {
    log.info('webhook: firma inválida, rechazado');
    res.writeHead(401).end();
    return;
  }

  const eventName = req.headers['x-github-event'];
  let payload: EventPayload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    res.writeHead(400).end();
    return;
  }

  // ping is GitHub's own delivery test when the webhook is created — always
  // a 200, never worth logging as noise.
  if (eventName !== 'ping') {
    try {
      const repos = await loadRepos();
      const trackedRepos = repos.map((r) => r.productRepo);
      // What the dashboard has open of it, read again (#368): whether or not
      // the event starts a run.
      const change = typeof eventName === 'string' ? githubChangeOf(eventName, payload, trackedRepos) : null;
      if (change) applyGithubChange(change);
      const target = typeof eventName === 'string' ? scopeForEvent(eventName, payload, trackedRepos, config.githubLogin) : null;
      if (target) {
        debouncer.schedule(target.repo, target.scope, comesInBursts(eventName as string) ? config.webhookBurstDebounceMs : config.webhookDebounceMs);
      }
    } catch (error) {
      // A malformed repos.json or a transient read failure must never make
      // GitHub retry-storm this endpoint — log and still 200 below.
      log.error('webhook: fallo evaluando el evento', error);
    }
  }

  res.writeHead(202).end();
}
