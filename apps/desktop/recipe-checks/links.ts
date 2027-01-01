import { isPublicHostname } from '@rig/catalog/catalog-format-v2';
import { fetchHttpsOnly } from '../src/main/fetch-https';
import type { LinkState } from './lint';

const TIMEOUT_MS = 15_000;
const AT_ONCE = 4;

/** Only a clear "not there" is `gone`. Many wikis answer scripts with 403, which says nothing about the page. */
export async function linkState(url: string, get: typeof fetchHttpsOnly = fetchHttpsOnly): Promise<LinkState> {
  try {
    if (!isPublicHostname(new URL(url).hostname)) return 'unconfirmed';
    const response = await get(url, TIMEOUT_MS);
    await response.body?.cancel();
    if (response.status === 404 || response.status === 410) return 'gone';
    return response.ok ? 'ok' : 'unconfirmed';
  } catch { return 'unconfirmed'; } // No answer may just mean this computer is offline.
}

export async function linkStates(urls: Iterable<string>, check: (url: string) => Promise<LinkState> = linkState): Promise<Map<string, LinkState>> {
  const waiting = [...new Set(urls)], states = new Map<string, LinkState>();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let url = waiting.shift(); url !== undefined; url = waiting.shift()) states.set(url, await check(url));
  }));
  return states;
}
