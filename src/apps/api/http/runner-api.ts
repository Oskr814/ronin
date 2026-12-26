import type { IncomingMessage, ServerResponse } from 'node:http';
import { Hono } from 'hono';
import type { NodeEnv } from '@platform/http/middleware.js';
import { machineRoutes } from '@domains/runners/machine-routes.js';
import { MAX_END_BYTES } from '@platform/runners/protocol.js';
import { answer } from './hono.js';

// The way in of a runner on another machine (#1340), on the tailnet
// listener: its own credential, not a person's session.

export const RUNNER_PREFIX = '/api/runners/';

const app = new Hono<NodeEnv>().route('/api/runners', machineRoutes());

export const handleRunner = (req: IncomingMessage, res: ServerResponse): Promise<void> => answer(app, req, res, {}, MAX_END_BYTES);
