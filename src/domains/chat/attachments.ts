import { rm } from 'node:fs/promises';
import { keepFiles, type Attachment, type Upload } from '@platform/agents/conversation/attachments.js';
import { filesDirFor } from './paths.js';

// What people attach to the chat (#1079), in its conversation's directory of
// ronin's data: the rules are every conversation's
// (platform/agents/conversation/attachments.ts). cleanup.ts deletes them.

export const keepAttachments = (conversation: string, files: Upload[]): Promise<Attachment[]> => keepFiles(filesDirFor(conversation), files);

// The ones just kept for a message that was already there.
export async function dropAttachments(files: Attachment[]): Promise<void> {
  for (const f of files) await rm(f.path, { force: true });
}
