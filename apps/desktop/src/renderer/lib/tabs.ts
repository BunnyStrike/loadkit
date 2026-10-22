/**
 * Bumper tab-switching (LB/RB → `tabPrev`/`tabNext`), Steam Big Picture-style: the top bar's
 * tabs in their on-screen order, cycling with wrap-around.
 *
 * WHY THIS EXISTS (2026-09-05): the 0.1.22 nav trail showed two `tabNext` presses reaching the
 * renderer and doing nothing — both input sources decode the bumpers (GamepadPoller button 4/5,
 * evdev BTN_TL/BTN_TR) and InputBridge exposes `onTab`, but nothing ever subscribed. This is the
 * pure half: which tab a press lands on. App.tsx turns the answer into a route.
 */

/** The routes that are top-bar tabs. Besides the bumper stops (see `tabOrder`) the union also
 *  includes non-stop tabs (`settings`, `account`) used only for the top bar's highlight.
 *  `minecraft` is present only when its feature flag is on (TopBar hides the button otherwise,
 *  so it must not be a bumper stop either). */
export type TabName = 'library' | 'games' | 'apps' | 'guides' | 'minecraft' | 'settings' | 'account' | 'downloads';

/** Every route the app has, mapped to the tab it lives under — the same mapping TopBar uses for
 *  its `active` highlight. A nested screen (an app's Detail page, a recipe, a game's details, the
 *  pre-launch interstitial, the login form) counts as its parent tab, so RB from an app's Detail
 *  page goes to Guides (the next tab after Apps), not back to Library. */
const TAB_OF: Record<string, TabName> = {
  library: 'library',
  apps: 'apps',
  detail: 'apps',
  games: 'games',
  recipe: 'games',
  'game-details': 'games',
  'pre-launch': 'games',
  guides: 'guides',
  minecraft: 'minecraft',
  settings: 'settings',
  downloads: 'downloads',
  account: 'account',
  login: 'account',
};

/** The tab a route lives under, or null when it lives under none. The single source of truth
 *  for BOTH bumper switching (`nextTab`) and the top bar's active highlight. TopBar used to
 *  keep a second, drifted copy (`route === 'games' || route === 'recipe'`) that had never
 *  learned about `game-details` or `pre-launch`, so opening a game's details un-highlighted
 *  Games while the bumpers still correctly treated it as Games. */
export function tabForRoute(routeName: string): TabName | null {
  return TAB_OF[routeName] ?? null;
}

/** The bumper stops: content tabs only. Settings and Account are icon buttons in the top bar
 *  (Settings also on Start), not stops, so a couch player cycles what they came for. */
export function tabOrder(opts: { minecraftEnabled: boolean }): TabName[] {
  return opts.minecraftEnabled
    ? ['library', 'games', 'apps', 'guides', 'minecraft']
    : ['library', 'games', 'apps', 'guides'];
}

/**
 * The tab a bumper press lands on from `routeName`, or null when the route isn't under any tab
 * (unknown route — leave it alone rather than teleporting). A route under a tab that the order
 * doesn't currently contain (Minecraft with its flag off, and Settings/Account/Login, which are
 * never stops) is treated as sitting before the first stop, so RB goes to the first stop (Home)
 * and LB to the last content tab.
 */
export function nextTab(
  routeName: string,
  dir: -1 | 1,
  opts: { minecraftEnabled: boolean },
): TabName | null {
  const current = tabForRoute(routeName);
  if (!current) return null;
  const order = tabOrder(opts);
  const idx = order.indexOf(current);
  const from = idx === -1 ? (dir === 1 ? -1 : 0) : idx;
  return order[(from + dir + order.length) % order.length];
}

/** The route name to navigate to for a tab. Account resolves to the login form when there is no
 *  session — the same rule TopBar's Account button applies. */
export function routeForTab(tab: TabName, opts: { signedIn: boolean }): string {
  return tab === 'account' && !opts.signedIn ? 'login' : tab;
}
