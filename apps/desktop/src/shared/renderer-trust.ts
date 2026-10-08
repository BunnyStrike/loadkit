/** Shared by main and preload. Trust one document, never an entire file: scheme or host. */
export const TRUSTED_DOCUMENT_ARGUMENT = '--loadkit-document=';
export function isTrustedDocument(raw: string, expected: string): boolean {
  try {
    const actual = new URL(raw);
    const trusted = new URL(expected);
    if (!['file:', 'http:', 'https:'].includes(trusted.protocol) || trusted.username || trusted.password) return false;
    actual.hash = ''; trusted.hash = '';
    return actual.href === trusted.href;
  } catch { return false; }
}

/** External documentation links only. Native application protocols use dedicated handlers. */
export function browserLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 8192 || /[\x00-\x20\x7f\\]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function preloadDocument(args: string[]): string {
  const candidates = args.filter(arg => arg.startsWith(TRUSTED_DOCUMENT_ARGUMENT));
  if (candidates.length !== 1) return '';
  try { return decodeURIComponent(candidates[0].slice(TRUSTED_DOCUMENT_ARGUMENT.length)); }
  catch { return ''; }
}
