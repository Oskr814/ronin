import { getDb, type Db } from '@platform/db/db.js';
import type { RequestRecord } from './types.js';

// The portal's requests of these repos as the model keeps them (#839), by
// number: what Métricas and the autonomy read, not the portal's own table.
export async function listRequestRecords(repos: string[], db: Db = getDb()): Promise<RequestRecord[]> {
  if (!repos.length) return [];

  const rows = await db
    .selectFrom('requests')
    .innerJoin('projects', 'projects.id', 'requests.project_id')
    .select(['requests.data', 'requests.legacy_portal_number', 'projects.repo'])
    .where('requests.channel', '=', 'portal')
    .where('requests.legacy_portal_number', 'is not', null)
    .where('projects.repo', 'in', repos)
    .orderBy('requests.legacy_portal_number')
    .execute();

  return rows.map((r) => ({ ...(r.data as unknown as RequestRecord), number: r.legacy_portal_number!, repo: r.repo }));
}
