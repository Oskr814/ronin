import { marked } from './vendor/marked.esm.js';
import DOMPurify from './vendor/purify.esm.js';

// Markdown as HTML that's safe to put in a page: parsed by marked and
// cleaned by DOMPurify, since whatever comes from GitHub (a PR from anyone,
// a comment) or from an agent is untrusted. Links open outside. The
// dashboard adds its own on top (lib/md.ts); a preview's chat (apps/live)
// draws ronin's answers with it, like the dashboard's column (#1173).

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
  if (node.tagName === 'INPUT') node.setAttribute('disabled', '');
});

// ALLOWED_URI_REGEXP is checked against every attribute DOMPurify doesn't
// count as URI-safe, not only the links: the ones marked writes (a task's
// type="checkbox", an <ol start>, a table cell's align) are named here, or
// they'd be dropped and a task would show as a text box.
const PURIFY = {
  FORBID_TAGS: ['style', 'form', 'button', 'select', 'textarea', 'iframe', 'video', 'audio'],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
  ADD_URI_SAFE_ATTR: ['type', 'start', 'align'],
};

// `images: false` leaves the images out, for a page whose CSP won't load them.
export function cleanMarkdown(text: string, { images = true }: { images?: boolean } = {}): string {
  const html = marked.parse(text, { gfm: true, breaks: true });

  return DOMPurify.sanitize(html, images ? PURIFY : { ...PURIFY, FORBID_TAGS: [...PURIFY.FORBID_TAGS, 'img'] });
}
