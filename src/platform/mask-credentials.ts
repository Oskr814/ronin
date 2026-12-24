import { redact } from './logger.js';

// The shapes of a credential that a log may print: a token, a key, the
// password of a URL or of an assignment. GitHub masks the repository's
// secrets itself; these are the ones it doesn't know.
const CREDENTIALS: Array<[RegExp, string]> = [
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[token]'],
  [/\b(sk-[A-Za-z0-9_-]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, '[token]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[token]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[clave privada]'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1[oculto]@'],
  [/(\b(?:authorization|bearer)\b[:\s]+(?:bearer\s+)?)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[oculto]'],
  [/(\b[\w.-]*(?:password|passwd|secret|token|api[_-]?key)[\w.-]*\s*[=:]\s*["']?)[^\s"']{6,}/gi, '$1[oculto]'],
];

export function maskCredentials(text: string): string {
  return CREDENTIALS.reduce((out, [shape, mask]) => out.replace(shape, mask), redact(text));
}
