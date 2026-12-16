import { marked } from '@apps/dashboard/vendor/marked.esm.js';
import DOMPurify from '@apps/dashboard/vendor/purify.esm.js';
import { githubWebUrl } from '@apps/dashboard/src/lib/github-web.js';

// Markdown from GitHub. Whatever comes from there (a PR from anyone, a
// comment) is untrusted: it's parsed by marked and then cleaned by DOMPurify
// before it reaches the page. Images become links (the CSP wouldn't load
// them anyway), except the screenshots ronin publishes (/api/evidence) and
// the ones of hosts the server proxies (/api/md-images: Sonar, and any extra
// in DASHBOARD_MD_IMAGE_HOSTS). Links open outside, and a #123 carries the
// item it is (data-ref), which opens here when the sidebar has it
// (lib/markdown.tsx).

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
const cache = new Map<string, string>();

const safeRepo = (repo: string) => /^[\w.-]+\/[\w.-]+$/.test(repo);

// A screenshot ronin published (evidenceUrl in runtime/evidence-store.ts) of
// a repo on the dashboard, as the server serves it from its clone.
export function evidenceSrc(repos: string[], src: string | null | undefined): string | null {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/blob\/([0-9a-f]{7,40})\/([^?#]+)\?raw=true$/.exec(src ?? '');
  if (!m || !repos.includes(m[1])) return null;
  return `/api/evidence/${m[1]}/${m[2]}/${m[3]}`;
}

export function proxiedSrc(hosts: string[], src: string | null | undefined): string | null {
  let url: URL;

  try {
    url = new URL(src ?? '');
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
  if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) return null;

  return `/api/md-images?url=${encodeURIComponent(url.toString())}`;
}

export interface MdOpts {
  repos: string[];
  // Hosts whose images /api/md-images will fetch (the snapshot's mdImageHosts).
  imageHosts?: string[];
}

// `repos`: the dashboard's, whose screenshots it shows.
export function md(text: string | null | undefined, repo: string, repos: string[] | MdOpts): string {
  const opts: MdOpts = Array.isArray(repos) ? { repos } : repos;
  const key = `${repo}\n${(opts.imageHosts ?? []).join(',')}\n${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const clean = DOMPurify.sanitize(marked.parse(text ?? '', { gfm: true, breaks: true }), PURIFY);
  const tpl = document.createElement('template');
  tpl.innerHTML = clean;
  for (const img of tpl.content.querySelectorAll('img')) replaceImage(img, opts);
  if (safeRepo(repo)) linkRefs(tpl.content, repo);
  const html = tpl.innerHTML;
  if (cache.size > 200) cache.clear();
  cache.set(key, html);
  return html;
}

// An image the CSP won't load becomes a link (`[imagen]`, or its alt). A
// badge already inside a link (`[![alt](src)](href)`) keeps that link:
// nesting another `<a>` splits the markup and the heading goes empty.
function replaceImage(img: HTMLImageElement, opts: MdOpts) {
  const src = img.getAttribute('src') ?? '#';
  const label = `[imagen${img.alt ? `: ${img.alt}` : ''}]`;
  const shot = evidenceSrc(opts.repos, img.getAttribute('src'));
  const local = shot ?? proxiedSrc(opts.imageHosts ?? [], img.getAttribute('src'));
  const wrapping = img.closest('a');

  if (local) {
    // A screenshot is a block of its own; a proxied image (a bot's badge or
    // icon) stays inline with its text, as GitHub shows it.
    img.src = local;
    img.className = shot ? 'md-shot' : 'md-inline';
    img.loading = 'lazy';
    img.dataset.label = label;
    if (wrapping) return;
    const link = document.createElement('a');
    link.href = src;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    img.replaceWith(link);
    link.append(img);
    return;
  }

  if (wrapping) {
    img.replaceWith(label);
    return;
  }

  const link = document.createElement('a');
  link.href = src;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label;
  img.replaceWith(link);
}

// Each #123 in the text, a link to it on GitHub that knows which item it is.
function linkRefs(root: DocumentFragment, repo: string) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('a, code, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) if (/(^|[^\w&/])#\d+\b/.test(walker.currentNode.nodeValue ?? '')) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const frag = document.createDocumentFragment();
    let last = 0;
    const text = node.nodeValue ?? '';
    for (const m of text.matchAll(/(^|[^\w&/])#(\d+)\b/g)) {
      const at = m.index + m[1].length;
      frag.append(text.slice(last, at));
      const link = document.createElement('a');
      link.href = githubWebUrl(`${repo}/issues/${m[2]}`);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.dataset.ref = `${repo}#${m[2]}`;
      link.textContent = `#${m[2]}`;
      frag.append(link);
      last = at + m[2].length + 1;
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}
