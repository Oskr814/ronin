import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { getDb } from '@platform/db/db.js';
import { body, jsonBody, onError, onlyJson, type NodeEnv } from '@platform/http/middleware.js';
import { beatSchema, joinSchema, pauseSchema, PROTOCOL } from '@platform/runners/protocol.js';
import { beatRunner, joinRunner, pauseFromMachine, RunnerError } from './store.js';

// What a runner's machine calls (#1340; the messages, in
// platform/runners/protocol.ts), under /api/runners. No session: the code
// the first time, its own credential after.

const secretOf = (c: Context) => /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1] ?? '';

function sameProtocol(protocol: number): void {
  if (protocol === PROTOCOL) return;

  const who = protocol < PROTOCOL ? 'el runner' : 'el nodo central';
  throw new RunnerError(`El runner y el nodo central tienen versiones de ronin que no se entienden: falta actualizar ${who}.`, { status: 426 });
}

const REMOVED = () => new RunnerError('Este runner ya no está en ronin: lo quitaron desde Ajustes.', { status: 401 });

export function machineRoutes() {
  const json: MiddlewareHandler = jsonBody(8_000, 'pedido inválido');

  return new Hono<NodeEnv>()
    .onError(onError)
    .notFound((c) => c.json({ error: 'no existe' }, 404))
    .post('/join', onlyJson, json, body(joinSchema), async (c) => {
      const { code, protocol, machine } = c.req.valid('json');
      sameProtocol(protocol);

      return c.json(await joinRunner(getDb(), code, machine), 200);
    })
    .post('/beat', onlyJson, json, body(beatSchema), async (c) => {
      const { protocol, machine } = c.req.valid('json');
      sameProtocol(protocol);
      const orders = await beatRunner(getDb(), secretOf(c), machine);
      if (!orders) throw REMOVED();

      return c.json(orders, 200);
    })
    .post('/pause', onlyJson, json, body(pauseSchema), async (c) => {
      const orders = await pauseFromMachine(getDb(), secretOf(c), c.req.valid('json').paused);
      if (!orders) throw REMOVED();

      return c.json(orders, 200);
    });
}
