import type { TipContext } from './submission';

/** The trailing slash is load-bearing: apps/loadkit-site is trailingSlash:true, so /tip without
 *  it costs a redirect hop on a phone that just scanned a code. */
export const TIP_PAGE = 'https://getloadkit.com/tip/';

/** Pure. Everything here becomes `claimed` context on arrival, because a URL is editable — the
 *  site sends contextSource:"claimed" and the catalog forces it regardless. */
export function tipHandoffUrl(c: TipContext, game: { slug: string | null; name: string }): string {
  const u = new URL(TIP_PAGE);
  if (game.slug) u.searchParams.set('game', game.slug);
  u.searchParams.set('title', game.name);
  u.searchParams.set('v', c.appVersion);
  u.searchParams.set('plat', c.platform);
  u.searchParams.set('dev', c.deviceClass);
  u.searchParams.set('launcher', c.launcher);
  return u.toString();
}
