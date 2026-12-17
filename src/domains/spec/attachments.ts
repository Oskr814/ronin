import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { keepFiles, type Upload } from '@platform/agents/conversation/attachments.js';
import type { SpecAttachment } from './store.js';

// What the team attaches to a message of a spec's conversation (#772), in
// its session's directory: the rules are every conversation's
// (platform/agents/conversation/attachments.ts).

export { ACCEPTED, AttachmentRefused, MAX_BYTES, MAX_FILES, refusalOf, safeName } from '@platform/agents/conversation/attachments.js';

export const sessionAttachmentsDir = (sessionId: string) => join(config.specAttachmentsDir, sessionId);

export const keepAttachments = (sessionId: string, files: Upload[]): Promise<SpecAttachment[]> => keepFiles(sessionAttachmentsDir(sessionId), files);

export async function dropAttachments(sessionId: string): Promise<void> {
  await rm(sessionAttachmentsDir(sessionId), { recursive: true, force: true });
}
