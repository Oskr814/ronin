import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MAX_BYTES, MAX_FILES, type Upload } from '@platform/agents/conversation/attachments.js';

// A message to a conversation with ronin as the page sends it: multipart
// when it carries files (each under `files`), JSON otherwise.

// The files and the rest of the form.
const MAX_BODY = MAX_FILES * MAX_BYTES + 256 * 1024;

export const limited = bodyLimit({
  maxSize: MAX_BODY,
  onError: (c) => c.json({ error: `Se adjuntan hasta ${MAX_FILES} archivos de ${MAX_BYTES / 1024 / 1024} MB.` }, 413),
});

export interface Form {
  fields: Record<string, string>;
  files: Upload[];
}

export async function readForm(c: Context): Promise<Form> {
  const type = c.req.header('content-type') ?? '';
  if (type.startsWith('application/json')) {
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const fields = Object.fromEntries(Object.entries(raw).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])));

    return { fields, files: [] };
  }

  const body = await c.req.parseBody({ all: true });
  const fields: Record<string, string> = {};
  const files: Upload[] = [];
  for (const [key, value] of Object.entries(body)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (typeof one === 'string') fields[key] = one;
      else if (key === 'files') files.push({ name: one.name, size: one.size, bytes: () => one.arrayBuffer() });
    }
  }

  return { fields, files };
}
