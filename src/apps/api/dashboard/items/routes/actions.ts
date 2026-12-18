import { Hono } from 'hono';
import { z } from 'zod';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { recordIssueAnswers, runComment } from '../actions.js';
import type { Wake } from '../types.js';
import { addDetailComment, expireDetails } from '../detail.js';
import { itemContext } from '../service.js';
import { itemActionFor } from '../service/acts.js';
import { MAX_BODY, NO_ITEM } from './shared.js';

// What's asked of an item: one of its actions, the answers to its issue's
// questions, a comment. `wake`: starts the run of an issue or PR now.
export function actionsRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // { action, text?, app?, repo?, pr?, base? }
      .post(
        '/:id/actions',
        onlyJson,
        jsonBody(MAX_BODY, 'falta la acción'),
        body(
          z.object({
            action: z.string({ error: 'falta la acción' }),
            text: z.unknown().optional(),
            app: z.unknown().optional(),
            repo: z.string().max(200).optional(),
            // The pull request to link (#945), and the one it replaces or the one unlinked (#956).
            pr: z.number().int().positive().optional(),
            old: z.number().int().positive().optional(),
            // The branch Delegar a ronin starts from (#1040).
            base: z.string().max(255).optional(),
          }),
        ),
        async (c) => {
          const person = { session: c.env.session, access: c.env.access };

          return c.json(await itemActionFor(person, c.req.param('id'), c.req.valid('json'), wake), 200);
        },
      )

      // { text }: the answers to an issue's questions (#661), kept in ronin.
      .post('/:id/answers', onlyJson, jsonBody(MAX_BODY, 'faltan las respuestas'), body(z.object({ text: z.unknown() })), async (c) => {
        const ctx = await itemContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_ITEM, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const issue = ctx.ref.kind === 'issue' ? ctx.ref.number : ctx.ref.kind === 'pr' ? ctx.ref.issue : undefined;
        if (issue === undefined) return c.json({ error: 'Este ítem no tiene un issue de GitHub.' }, 400);
        return c.json(await recordIssueAnswers(ctx.entry, issue, c.env.session.login, c.req.valid('json').text), 200);
      })

      // { on: issue | pr, text }
      .post(
        '/:id/comment',
        onlyJson,
        jsonBody(MAX_BODY, 'falta el comentario'),
        body(z.object({ on: z.enum(['issue', 'pr'], { error: 'falta dónde comentar' }), text: z.unknown() })),
        async (c) => {
          const { on, text } = c.req.valid('json');
          const ctx = await itemContext(c.env.access, c.req.param('id'));
          if (!ctx) return c.json(NO_ITEM, 404);
          const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
          if (refused) return refused;
          const { url, comment, number } = await runComment(ctx.entry, ctx.detail, c.env.session, on, text);
          // In the conversation right away; the read that follows confirms it.
          addDetailComment(ctx.entry.productRepo, number, comment);
          expireDetails(ctx.entry.productRepo, number);
          return c.json({ url }, 200);
        },
      )
  );
}
