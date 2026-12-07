import { Hono } from 'hono';
import { z } from 'zod';
import { log } from '@platform/logger.js';
import { sees } from '../access/access.js';
import type { Access, DashboardEnv } from '@domains/access/types.js';
import { HISTORY_DAYS } from '@platform/agents/runs.js';
import { notifyChange } from '@platform/events/changes.js';
import { MAX_UPLOAD_BODY, meetingDetail, meetingOriginal, meetingRow, parseUpload } from './board.js';
import { approveMeeting, discardMeeting } from './approve.js';
import { refusal, visibleRepos, visibleRuns } from '../access/visible.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { launchMeetingWorker, retryMeeting } from './launch.js';
import { askAdjustment, createMeeting, getMeeting, listMeetings, MESSAGE_MAX } from './meetings.js';

// Reuniones (#62) from the dashboard, in Hono (#235, stage 6) — server/
// apps/api/routes.ts mounts them under /api/meetings:
//   GET  /                the meetings whose notes were uploaded, of the repos it sees (meetings/board.ts)
//   POST /                uploads one: the notes as a file or pasted
//   GET  /<n>             one of them, with its notes' text
//   GET  /<n>/original    the file as it was uploaded, to download
//   POST /<n>/retry       reads it again, after its reading failed
//   POST /<n>/approve     creates what the person chose of its proposals, as them (meetings/approve.ts)
//   POST /<n>/discard     sets the rest of it aside
//   POST /<n>/messages    asks ronin to adjust what it proposed (#841)

const MISSING = { error: 'no existe esa reunión' };

// A meeting of a repo the session sees, or none: one it doesn't see is one
// that isn't there.
async function visibleMeeting(access: Access, n: string) {
  const meeting = /^\d+$/.test(n) ? await getMeeting(Number(n)) : undefined;
  return meeting && sees(access, meeting.repo) ? meeting : undefined;
}

// A change only as JSON, which a plain HTML form can't send.

// ronin reads it right away; if the launch fails, the tick does.
const launch = (n: number) => launchMeetingWorker(n).catch((error) => log.error(`reuniones: no se pudo lanzar el worker de R-${n}`, error));

export function meetingsRoutes() {
  const upload = z.record(z.string(), z.unknown());
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => {
      const access = c.env.access;
      const meetings = (await listMeetings()).filter((m) => sees(access, m.repo));
      return c.json({ meetings: meetings.map(meetingRow).sort((a, b) => b.number - a.number) }, 200);
    })
    .post('/', onlyJson, jsonBody(MAX_UPLOAD_BODY, 'el pedido no llegó bien, o el archivo pesa más de 10 MB'), body(upload), async (c) => {
      const given = c.req.valid('json');
      // Before reading the notes: a repo it sees but can't upload to.
      const refused = typeof given.repo === 'string' && sees(c.env.access, given.repo) ? refusal(c, c.env.access, given.repo, 'notas') : null;
      if (refused) return refused;
      // The same notes twice: a 409 with the meeting they went to (DuplicateMeeting).
      const meeting = await createMeeting(await parseUpload(given, await visibleRepos(c.env.access), c.env.session.login));
      await launch(meeting.number);
      return c.json(meetingRow((await getMeeting(meeting.number)) ?? meeting), 200);
    })
    .get('/:n', async (c) => {
      const meeting = await visibleMeeting(c.env.access, c.req.param('n'));
      if (!meeting) return c.json(MISSING, 404);
      return c.json(await meetingDetail(meeting, await visibleRuns(c.env.access, HISTORY_DAYS)), 200);
    })
    .get('/:n/original', async (c) => {
      const meeting = await visibleMeeting(c.env.access, c.req.param('n'));
      if (!meeting) return c.json(MISSING, 404);
      const original = await meetingOriginal(meeting);
      if (!original) return c.json({ error: 'esas notas se pegaron: no hay archivo' }, 404);
      return c.body(new Uint8Array(original.data), 200, original.headers);
    })
    .post('/:n/retry', async (c) => {
      const meeting = await visibleMeeting(c.env.access, c.req.param('n'));
      if (!meeting) return c.json(MISSING, 404);
      const refused = refusal(c, c.env.access, meeting.repo, 'notas');
      if (refused) return refused;
      if (!(await retryMeeting(meeting.number, c.env.session.login))) return c.json({ error: 'esa reunión no falló: no hay nada que reintentar' }, 409);
      await launch(meeting.number);
      return c.json({ ok: true }, 200);
    })
    .post('/:n/messages', onlyJson, jsonBody(64 * 1024, 'el pedido no llegó bien'), body(z.object({ text: z.string() })), async (c) => {
      const meeting = await visibleMeeting(c.env.access, c.req.param('n'));
      if (!meeting) return c.json(MISSING, 404);
      const refused = refusal(c, c.env.access, meeting.repo, 'aprobar');
      if (refused) return refused;
      const text = c.req.valid('json').text.trim();
      if (!text) return c.json({ error: 'Falta el texto.' }, 400);
      if (text.length > MESSAGE_MAX) return c.json({ error: `El mensaje pasa de ${MESSAGE_MAX} caracteres.` }, 400);
      if (!(await askAdjustment(meeting.number, c.env.session.login, text)))
        return c.json({ error: 'Lo propuesto ya no se puede ajustar: se creó algo de ello o la reunión ya no espera revisión.' }, 409);
      await launch(meeting.number);
      return c.json({ ok: true }, 200);
    })
    .post('/:n/discard', onlyJson, async (c) => {
      const meeting = await visibleMeeting(c.env.access, c.req.param('n'));
      if (!meeting) return c.json(MISSING, 404);
      const refused = refusal(c, c.env.access, meeting.repo, 'aprobar');
      if (refused) return refused;
      await discardMeeting(meeting.number, c.env.session.login);
      return c.json({ status: 'discarded' }, 200);
    })
    .post('/:n/approve', onlyJson, jsonBody(512 * 1024, 'el pedido no llegó bien'), body(z.object({ items: z.unknown().optional() })), async (c) => {
      const meeting = await visibleMeeting(c.env.access, c.req.param('n'));
      const entry = meeting && (await visibleRepos(c.env.access)).find((e) => e.productRepo === meeting.repo);
      if (!meeting || !entry) return c.json(MISSING, 404);
      const refused = refusal(c, c.env.access, meeting.repo, 'aprobar');
      if (refused) return refused;
      const outcome = await approveMeeting(entry, meeting.number, c.env.session, c.req.valid('json').items);
      // The next snapshot lists the new issues: it waits for the read that starts now.
      notifyChange({ type: 'github', repo: entry.productRepo, wait: true });
      return c.json(outcome, 200);
    });
}
