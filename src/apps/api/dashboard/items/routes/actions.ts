import { Hono } from 'hono';
import { z } from 'zod';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { recordIssueAnswers } from '../actions.js';
import type { Wake } from '../types.js';
import { itemContext } from '../service.js';
import { commentFor, itemActionFor } from '../service/acts.js';
import { itemRef } from '../service/context.js';
import { switchAgentFor } from '../service/switch-agent.js';
import { checkIssue } from '../service/delegable.js';
import { MAX_BODY, NO_ITEM } from './shared.js';

const seen = z.object({ state: z.string().max(200), assignee: z.string().max(200).nullable().optional() });

// What's asked of an item: one of its actions, the answers to its issue's
// questions, a comment. `wake`: starts the run of an issue or PR now.
export function actionsRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // { action, text?, app?, repo?, pr?, base?, run?, fresh?, seen? }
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
            // The agent and level, or model, it runs with (#1137).
            run: z.object({ agent: z.string().max(40), level: z.string().max(20).optional(), model: z.string().max(200).optional() }).optional(),
            // A preview up, from scratch (#1073).
            fresh: z.boolean().optional(),
            // How its page showed the issue it delegates (#1146).
            seen: seen.optional(),
          }),
        ),
        async (c) => {
          const person = { session: c.env.session, access: c.env.access };

          return c.json(await itemActionFor(person, c.req.param('id'), c.req.valid('json'), wake), 200);
        },
      )

      // { agent }: the connection its work goes on with, its own being out of quota.
      .post(
        '/:id/agent',
        onlyJson,
        jsonBody(MAX_BODY, 'falta el agente'),
        body(z.object({ agent: z.string({ error: 'falta el agente' }).max(40) })),
        async (c) => {
          const person = { session: c.env.session, access: c.env.access };

          return c.json(await switchAgentFor(person, c.req.param('id'), c.req.valid('json').agent, wake), 200);
        },
      )

      // { seen? }: whether its issue is still as its page showed it, before delegating it (#1146).
      .post('/:id/delegate-check', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), body(z.object({ seen: seen.optional() })), async (c) => {
        const ctx = await itemRef(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_ITEM, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        return c.json(await checkIssue(ctx.entry.productRepo, ctx.ref, c.req.valid('json').seen), 200);
      })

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
          const { url } = await commentFor({ session: c.env.session, access: c.env.access }, c.req.param('id'), on, text);

          return c.json({ url }, 200);
        },
      )
  );
}
