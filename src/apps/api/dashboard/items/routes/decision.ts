import { Hono } from 'hono';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { dropCloseNote, noteClosing } from '@domains/portal/close-note.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { isSpecPr, type DecideId } from '../actions/decide.js';
import { runDecision } from '../decision.js';
import type { Discussion, Wake } from '../types.js';
import { refIssue } from '../detail.js';
import { expirePersonFiles, knownPending } from '../files.js';
import { expireItem } from '../freshness.js';
import { expireGithub } from '../github.js';
import { filesContext, itemContext, mustOffer } from '../service.js';
import { MAX_BODY, NO_PR, numbersOf } from './shared.js';

// The decision as the item's list names it; null for the ones that aren't in it.
function listedAs(decision: unknown, pr: Discussion): DecideId | null {
  if (decision === 'merge') return 'merge';
  if (decision === 'close') return 'close-pr';
  if (decision === 'approve') return isSpecPr(pr) ? 'approve-spec' : 'approve';

  return null;
}

// On a PR ronin opened: approve and merge it, ask for an adjustment, or close it, as the person (#195).
export function decisionRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // { decision: approve | merge | adjust-line | close | answer | notes, text?, headSha?, closeIssue?, path?, subject?, side?, line?, startLine?, notes? }
      .post('/:id/decision', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const id = c.req.param('id');
        const [ctx, files] = await Promise.all([itemContext(c.env.access, id), filesContext(c.env.access, id)]);
        if (!ctx?.detail.pr || !files) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        // Approving, merging and closing are in the item's list (#1081): what it doesn't offer them isn't done.
        const asked = listedAs(given.decision, ctx.detail.pr);
        if (asked) await mustOffer(ctx, { login: c.env.session.login, access: c.env.access }, asked);

        const issueNumber = refIssue(ctx.ref);
        // Closing it with its issue: the reason also goes to whoever asked for
        // it in the portal, kept before GitHub hears of it (follow.ts).
        const reason = typeof given.text === 'string' ? given.text.trim() : '';
        const noted =
          given.decision === 'close' && given.closeIssue === true && reason
            ? await noteClosing(ctx.entry.productRepo, { issue: issueNumber, pr: files.prNumber }, reason, c.env.session.login)
            : null;
        try {
          const pending = await knownPending(c.env.session, ctx.entry.productRepo, files.prNumber);
          const done = await runDecision(
            ctx.entry,
            { prNumber: files.prNumber, ...(issueNumber !== undefined ? { issueNumber } : {}), files: files.files, pr: ctx.detail.pr, pending },
            c.env.session,
            given,
            config.githubLogin,
            wake,
          );
          // Its review, its comments, its state: all of it on the page and in the sidebar.
          expireItem(ctx.entry.productRepo, [...numbersOf(ctx.ref), files.prNumber]);
          // Without a pending review the decision left the person's own as it was: read again without making them wait.
          expirePersonFiles(c.env.session.login, ctx.entry.productRepo, files.prNumber, { wait: pending !== null });
          expireGithub(ctx.entry.productRepo);
          return c.json(done, 200);
        } catch (error) {
          // Refused: the page offered it from an old read of the PR, or it moved meanwhile.
          if (given.decision === 'merge') {
            expireItem(ctx.entry.productRepo, [files.prNumber]);
            expireGithub(ctx.entry.productRepo);
          }
          if (noted !== null) await dropCloseNote(noted).catch((e) => log.error(`tablero: no se pudo quitar el motivo del pedido P-${noted}`, e));
          throw error;
        }
      })
  );
}
