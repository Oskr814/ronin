import { Hono } from 'hono';
import { z } from 'zod';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { MAX_VARS } from '@domains/runtime/preview-vars.js';
import { changePreviewVarsFor, previewVarsFor } from '../service/preview-vars.js';

// The variables of the item's preview (#1162). Their values come in here
// and nowhere else, and no answer has them.

const MAX_VARS_BODY = 256 * 1024;
const name = z.string({ error: 'falta el nombre de la variable' }).max(100, { error: 'el nombre de una variable lleva hasta 100 caracteres' });

export function previewVarsRoutes() {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/:id/preview-vars', async (c) => c.json(await previewVarsFor({ session: c.env.session, access: c.env.access }, c.req.param('id')), 200))

      // { set: [{ name, value }], remove: [name], restart? }: false when the preview is brought up right after
      .post(
        '/:id/preview-vars',
        onlyJson,
        jsonBody(MAX_VARS_BODY, 'faltan las variables'),
        body(
          z
            .object({
              set: z
                .array(z.object({ name, value: z.string({ error: 'falta el valor de la variable' }) }))
                .max(MAX_VARS)
                .default([]),
              remove: z.array(name).max(MAX_VARS).default([]),
              restart: z.boolean().default(true),
            })
            .refine((change) => change.set.length + change.remove.length > 0, { error: 'faltan las variables' }),
        ),
        async (c) => c.json(await changePreviewVarsFor({ session: c.env.session, access: c.env.access }, c.req.param('id'), c.req.valid('json')), 200),
      )
  );
}
