import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { body, jsonBody, onError, onlyJson, type NodeEnv } from '@platform/http/middleware.js';
import {
  beatSchema,
  callSchema,
  claimSchema,
  endSchema,
  eventsSchema,
  joinSchema,
  MAX_END_BYTES,
  MAX_EVENTS_BYTES,
  pauseSchema,
  PROTOCOL,
  type RemoteCall,
  type RemoteEvent,
  type RunEnd,
} from '@platform/runners/protocol.js';
import { readUpdates } from '@platform/version/updates.js';
import { addCall, addEvents, callAnswer, endRun } from '@platform/runners/runs.js';
import { handOver } from './hand-over.js';
import { beatRunner, joinRunner, machineOf, pauseFromMachine, RunnerError } from './store.js';

// What a runner's machine calls (#1340; the messages, in
// platform/runners/protocol.ts), under /api/runners. No session: the code
// the first time, its own credential after.

const secretOf = (c: Context) => /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1] ?? '';

// Not while it's still changing: it may go back to the one before.
function settledVersion(): { version?: string } {
  const { version, updatesDir } = config;

  return version && readUpdates(updatesDir).update?.state !== 'going' ? { version } : {};
}

function sameProtocol(protocol: number): void {
  if (protocol === PROTOCOL) return;

  const who = protocol < PROTOCOL ? 'el runner' : 'el nodo central';
  throw new RunnerError(`El runner y el nodo central tienen versiones de ronin que no se entienden: falta actualizar ${who}.`, {
    status: 426,
    details: settledVersion(),
  });
}

const REMOVED = () => new RunnerError('Este runner ya no está en ronin: lo quitaron desde Ajustes.', { status: 401 });

const NOT_ITS_RUN = () => new RunnerError('Esa corrida ya no es de este runner.', { status: 410 });

// Before its body is read: only a runner may send one that heavy.
const known: MiddlewareHandler<MachineEnv> = async (c, next) => {
  const machine = await machineOf(getDb(), secretOf(c));
  if (!machine) throw REMOVED();
  c.set('machine', machine);

  return next();
};

type MachineEnv = NodeEnv & { Variables: { machine: NonNullable<Awaited<ReturnType<typeof machineOf>>> } };

export function machineRoutes() {
  const json: MiddlewareHandler = jsonBody(8_000, 'pedido inválido');

  return new Hono<MachineEnv>()
    .onError(onError)
    .notFound((c) => c.json({ error: 'no existe' }, 404))
    .post('/join', onlyJson, json, body(joinSchema), async (c) => {
      const { code, protocol, machine } = c.req.valid('json');
      sameProtocol(protocol);

      return c.json(await joinRunner(getDb(), code, machine), 200);
    })
    .post('/beat', onlyJson, json, body(beatSchema), async (c) => {
      const { protocol, machine } = c.req.valid('json');
      // Heard also when it's too old to work: it's there, and it may be updating.
      const orders = await beatRunner(getDb(), secretOf(c), machine);
      sameProtocol(protocol);
      if (!orders) throw REMOVED();

      return c.json({ ...orders, ...settledVersion() }, 200);
    })
    .post('/pause', onlyJson, json, body(pauseSchema), async (c) => {
      const orders = await pauseFromMachine(getDb(), secretOf(c), c.req.valid('json').paused);
      if (!orders) throw REMOVED();

      return c.json(orders, 200);
    })
    .post('/claim', onlyJson, known, json, body(claimSchema), async (c) => {
      sameProtocol(c.req.valid('json').protocol);
      const machine = c.get('machine');

      return c.json({ run: machine.paused ? null : await handOver(getDb(), machine) }, 200);
    })
    .post('/runs/:id{[0-9]+}/events', onlyJson, known, jsonBody(MAX_EVENTS_BYTES, 'pedido inválido'), body(eventsSchema), async (c) => {
      const said = await addEvents(getDb(), c.get('machine').id, c.req.param('id'), c.req.valid('json').events as RemoteEvent[]);
      if (!said) throw NOT_ITS_RUN();

      return c.json(said, 200);
    })
    .post('/runs/:id{[0-9]+}/calls', onlyJson, known, jsonBody(MAX_END_BYTES, 'pedido inválido'), body(callSchema), async (c) => {
      const taken = await addCall(getDb(), c.get('machine').id, c.req.param('id'), c.req.valid('json') as RemoteCall);
      if (!taken) throw NOT_ITS_RUN();

      return c.json({}, 200);
    })
    .post('/runs/:id{[0-9]+}/calls/:call{[0-9a-f-]{36}}', known, async (c) => {
      const said = await callAnswer(getDb(), c.get('machine').id, c.req.param('id'), c.req.param('call'));
      if (!said) throw NOT_ITS_RUN();

      return c.json(said, 200);
    })
    .post('/runs/:id{[0-9]+}/end', onlyJson, known, jsonBody(MAX_END_BYTES, 'pedido inválido'), body(endSchema), async (c) => {
      if (!(await endRun(getDb(), c.get('machine').id, c.req.param('id'), c.req.valid('json') as RunEnd))) throw NOT_ITS_RUN();

      return c.json({}, 200);
    });
}
