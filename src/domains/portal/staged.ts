import { basename, join } from 'node:path';
import { host } from '@platform/host/host.js';
import { interviewText } from './interview.js';
import { requestImagePath, type PortalMessage, type PortalRequest } from './requests.js';

const textOf = (m: PortalMessage) => [interviewText(m), ...(m.similar ?? []).map((s) => `- ${s.title} (P-${s.number})`)].filter(Boolean).join('\n');

// A request's conversation as a read of it gets it (classify.ts): each
// message's text, with the interview's answers in words, and its images.
export const conversationOf = (request: PortalRequest) =>
  request.messages.map((m) => ({ from: m.from, text: textOf(m), images: m.images.map((file) => requestImagePath(request.number, file)) }));

// The request's images, copied into the run's output directory: they live
// in ronin's data, which the agent's user can't read (#257). The
// conversation, pointing at the copies.
export async function stageImages(conversation: ReturnType<typeof conversationOf>, dir: string): Promise<ReturnType<typeof conversationOf>> {
  const imagesDir = join(dir, 'images');
  let n = 0;
  const staged = [];
  for (const message of conversation) {
    const images = [];
    for (const image of message.images) {
      if (n === 0) await host().fs.mkdir(imagesDir, { recursive: true });
      const copy = join(imagesDir, `${++n}-${basename(image)}`);
      await host().fs.writeFile(copy, await host().fs.readFile(image));
      images.push(copy);
    }
    staged.push({ ...message, images });
  }
  return staged;
}
