/** Public endpoint probe. No account, cookies, credentials, token exchange or library access. */
import { GOG_AUTH_URL } from '../src/main/gog/provider';
let url = new URL(GOG_AUTH_URL);
try {
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== 'https:' || !['auth.gog.com', 'login.gog.com'].includes(url.hostname)) throw new Error();
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error();
      url = new URL(location, url);
      continue;
    }
    const html = response.status === 200 && response.headers.get('content-type')?.includes('text/html');
    await response.body?.cancel();
    if (!html) throw new Error();
    process.stdout.write(JSON.stringify({ status: response.status, origin: url.origin, html: true, authenticated: false }) + '\n');
    process.exit(0);
  }
  throw new Error();
} catch {
  process.stderr.write('GOG public sign-in endpoint probe failed. No account was used.\n');
  process.exitCode = 1;
}
