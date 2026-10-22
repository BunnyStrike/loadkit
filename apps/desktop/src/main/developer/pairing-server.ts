import { randomInt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse, createServer } from 'node:http';
import type { DeveloperKey } from '../../shared/types';
import { parsePublicKey } from './keys';

/**
 * The pairing page: a tiny HTTP form on the home network where a laptop pastes its public key.
 *
 * It is listening ONLY while the Add-a-key screen is open (the service closes it on leaving the
 * screen and on quit) and never for longer than 5 minutes. A pasted key is NOT saved here; it goes
 * to `onKey` as a pending key that the person must confirm on the device by its fingerprint.
 *
 * Protections: private-address clients only (the check runs before anything else, on the
 * IPv4-normalised address), a fresh 6-digit code compared in constant time, 5 wrong codes close
 * the page for good (a 6th attempt is refused even with the right code), one accepted key closes
 * it, 8 KB body cap, no external assets, a locked-down CSP, every echoed value HTML-escaped.
 */

export const PAIRING_PORT = 2223;
export const PAIRING_MINUTES = 5;
export const MAX_WRONG_CODES = 5;
export const MAX_BODY_BYTES = 8 * 1024;
const CODE_LENGTH = 6;
const LINGER_MS = 2000;

export type PairingClosedReason = 'confirmed' | 'wrong-codes' | 'timeout' | 'error' | 'closed';

export interface PairingServerDeps {
  /** `http.createServer`, injected. */
  listen: typeof createServer;
  /** Called with the client address after IPv4-mapped IPv6 has been unwrapped. */
  isPrivate: (ip: string) => boolean;
  /** Six decimal digits. */
  randomCode: () => string;
  now: () => number;
  /** A valid key arrived with the right code. Pending only: nothing has been saved. */
  onKey: (key: DeveloperKey, line: string) => void;
  /** The page stopped listening, and why. Not called for a close superseded by a new `open`. */
  onClosed?: (reason: PairingClosedReason, detail?: string) => void;
  /** Tests only; the real port is fixed. */
  port?: number;
}

/** Six random digits from the CSPRNG (leading zeros kept). */
export const randomPairingCode = (): string => String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0');

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Same-length compare in constant time; a length mismatch is simply wrong (the length is public). */
function codesEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `::ffff:192.168.1.5` -> `192.168.1.5`. Anything else is returned unchanged. */
export function normalizeRemote(address: string | undefined): string {
  const a = (address ?? '').trim();
  return /^::ffff:/i.test(a) ? a.slice(7) : a;
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'";
const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',
  Connection: 'close',
};

function page(message?: { text: string; ok?: boolean }, key = ''): string {
  const note = message ? `<p class="${message.ok ? 'ok' : 'err'}">${escapeHtml(message.text)}</p>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Add an SSH key to Loadkit</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:2rem auto;padding:0 1rem;background:#14110f;color:#f1e9dc}
h1{font-size:1.4rem}label{display:block;margin:1rem 0 .25rem}input,textarea{width:100%;box-sizing:border-box;font:inherit;padding:.5rem;background:#201b17;color:inherit;border:1px solid #6b5d4f;border-radius:6px}
textarea{min-height:9rem;font-family:ui-monospace,monospace;font-size:.85rem}button{margin-top:1rem;font:inherit;padding:.6rem 1.2rem;border:0;border-radius:6px;background:#e8a54b;color:#1b140c}
.err{color:#ff9d8a}.ok{color:#9be0a5}small{color:#b9ab9a}</style></head><body>
<h1>Add an SSH key to Loadkit</h1>
<p>Paste your public key (the one line from <code>~/.ssh/id_ed25519.pub</code>) and the 6-digit code shown on the TV.</p>
${note}
<form method="post" action="/" enctype="application/x-www-form-urlencoded">
<label for="code">Code from the TV</label><input id="code" name="code" inputmode="numeric" autocomplete="off" maxlength="6" required>
<label for="key">Public key</label><textarea id="key" name="key" spellcheck="false" required>${escapeHtml(key)}</textarea>
<p><small>Check it matches the fingerprint on your TV. On your computer: ssh-keygen -lf ~/.ssh/id_ed25519.pub</small></p>
<button type="submit">Send key</button></form>
<p><small>You will confirm the key's fingerprint on the TV before it is saved.</small></p>
</body></html>`;
}

const textPage = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head><body><p>${escapeHtml(body)}</p></body></html>`;

type Session = { host: string; origin: string; server: ReturnType<typeof createServer>; timer: ReturnType<typeof setTimeout>; code: string; expiresAt: number; wrong: number; done: boolean };

export function createPairingServer(deps: PairingServerDeps) {
  let current: Session | undefined;

  function end(s: Session, reason: PairingClosedReason, opts: { silent?: boolean; immediate?: boolean; detail?: string } = {}): void {
    if (s.done) return;
    s.done = true;
    clearTimeout(s.timer);
    if (current === s) current = undefined;
    try { s.server.close(); } catch { /* already closed */ }
    try { s.server.closeIdleConnections?.(); } catch { /* optional API */ }
    const dropAll = (): void => { try { s.server.closeAllConnections?.(); } catch { /* optional API */ } };
    if (opts.immediate) dropAll();
    else setTimeout(dropAll, LINGER_MS).unref?.(); // let the last response flush
    if (!opts.silent) { try { deps.onClosed?.(reason, opts.detail); } catch { /* a listener must not break the close */ } }
  }

  function send(res: ServerResponse, status: number, type: 'html' | 'text', body: string): void {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type === 'html' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' });
    res.end(body);
  }

  /** A refusal that never reads the body: answer, then drop the connection once it is flushed. */
  function refuse(req: IncomingMessage, res: ServerResponse, status: number, type: 'html' | 'text', body: string): void {
    const drop = (): void => { try { req.destroy(); } catch { /* socket gone */ } };
    if (typeof res.once === 'function') res.once('finish', drop); else drop();
    send(res, status, type, body);
  }

  function handle(s: Session, req: IncomingMessage, res: ServerResponse): void {
    // 1. Network gate, before anything else: no form, no state change, no counting.
    if (!deps.isPrivate(normalizeRemote(req.socket?.remoteAddress))) return refuse(req, res, 403, 'text', 'Forbidden');
    // 1b. The request must be for the address on the TV (not a DNS-rebinding name) and, for a POST,
    //     come from our own page. Not counted as a wrong code.
    if (String(req.headers['host'] ?? '').toLowerCase() !== s.host) return refuse(req, res, 403, 'text', 'Forbidden');
    const origin = req.headers['origin'];
    if (req.method === 'POST' && origin !== undefined && String(origin).toLowerCase() !== s.origin) return refuse(req, res, 403, 'text', 'Forbidden');
    // 2. Closed or past its deadline (a suspended machine can lag the timer).
    if (!s.done && deps.now() >= s.expiresAt) end(s, 'timeout');
    if (s.done) return refuse(req, res, 410, 'html', textPage('Closed', 'Pairing is closed. Start again from the TV.'));

    const path = (req.url ?? '/').split('?')[0];
    if (path !== '/') return refuse(req, res, 404, 'text', 'Not found');
    if (req.method === 'GET') return send(res, 200, 'html', page());
    if (req.method !== 'POST') return refuse(req, res, 405, 'text', 'Method not allowed');

    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/x-www-form-urlencoded') return refuse(req, res, 415, 'text', 'Unsupported media type');
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return refuse(req, res, 413, 'text', 'Too large');

    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    req.on('data', (c: Buffer) => {
      if (rejected) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) { rejected = true; chunks.length = 0; refuse(req, res, 413, 'text', 'Too large'); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (rejected) return;
      try { submit(s, res, Buffer.concat(chunks).toString('utf8')); } catch {
        // Never let a throw (e.g. from onKey) reach the event loop and take main down.
        try { send(res, 500, 'text', 'Error'); } catch { /* socket gone */ }
      }
    });
    req.on('error', () => { rejected = true; });
  }

  function submit(s: Session, res: ServerResponse, raw: string): void {
    // Re-check: another request may have closed the page while this body was arriving.
    if (s.done) return send(res, 410, 'html', textPage('Closed', 'Pairing is closed. Start again from the TV.'));
    if (deps.now() >= s.expiresAt) { end(s, 'timeout'); return send(res, 410, 'html', textPage('Closed', 'Pairing timed out. Start again from the TV.')); }
    const form = new URLSearchParams(raw);
    const code = form.get('code') ?? '';
    const keyText = form.get('key') ?? '';

    if (!codesEqual(code, s.code)) {
      s.wrong++;
      if (s.wrong >= MAX_WRONG_CODES) {
        end(s, 'wrong-codes');
        return send(res, 403, 'html', textPage('Closed', 'Too many wrong codes. Pairing is closed. Start again from the TV.'));
      }
      return send(res, 403, 'html', page({ text: 'That code is not right. Check the TV.' }, keyText));
    }
    const parsed = parsePublicKey(keyText);
    if (!parsed.ok) return send(res, 400, 'html', page({ text: parsed.reason }, keyText));

    // Accepted: stop listening first so a second submission cannot race this one.
    end(s, 'confirmed', { silent: true });
    try {
      deps.onKey(parsed.key, parsed.line);
    } finally {
      try { deps.onClosed?.('confirmed'); } catch { /* see end() */ }
    }
    send(res, 200, 'html', textPage('Key received', `Key received (${parsed.key.fingerprint}). Confirm it on the TV to finish.`));
  }

  return {
    /** Starts listening on 0.0.0.0 (IPv4 only) and returns the URL and a fresh code. A previous
     *  server is closed first so there is never more than one. */
    open(address: string): { url: string; code: string } {
      if (current) end(current, 'closed', { silent: true, immediate: true });
      const port = deps.port ?? PAIRING_PORT;
      const host = `${address}:${port}`.toLowerCase();
      const code = deps.randomCode();
      const expiresAt = deps.now() + PAIRING_MINUTES * 60_000;
      const s = { host, origin: `http://${host}` } as Session;
      s.server = deps.listen((req, res) => { try { handle(s, req, res); } catch { try { send(res, 500, 'text', 'Error'); } catch { /* socket gone */ } } });
      s.code = code; s.expiresAt = expiresAt; s.wrong = 0; s.done = false;
      s.timer = setTimeout(() => end(s, 'timeout'), PAIRING_MINUTES * 60_000);
      s.timer.unref?.();
      current = s;
      (s.server as { maxConnections?: number }).maxConnections = 8;
      // Slow or stalled clients must not hold a socket open.
      Object.assign(s.server, { requestTimeout: 15_000, headersTimeout: 15_000 });
      s.server.on('error', (e: NodeJS.ErrnoException) => end(s, 'error', { immediate: true, detail: e?.code ?? e?.message }));
      s.server.listen(port, '0.0.0.0');
      return { url: `http://${host}/`, code };
    },
    /** Stops listening now. Safe to call at any time. */
    close(): void { if (current) end(current, 'closed', { immediate: true }); },
    isOpen: (): boolean => current !== undefined,
  };
}

export type PairingServer = ReturnType<typeof createPairingServer>;
