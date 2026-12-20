// marked and DOMPurify, copied as they are into vendor/ and
// bundled with the pages that draw markdown (ui/markdown.ts): only what they use.
declare module '*/vendor/marked.esm.js' {
  export const marked: { parse(text: string, options: { gfm: boolean; breaks: boolean }): string };
}

declare module '*/vendor/purify.esm.js' {
  const DOMPurify: {
    sanitize(html: string, options: { FORBID_TAGS: string[]; ALLOWED_URI_REGEXP: RegExp; ADD_URI_SAFE_ATTR?: string[] }): string;
    addHook(hook: 'afterSanitizeAttributes', fn: (node: Element) => void): void;
  };
  export default DOMPurify;
}
