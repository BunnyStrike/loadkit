/**
 * Bumper tab-switching (LB/RB → `tabPrev`/`tabNext`), Steam Big Picture-style: the top bar's
 * tabs in their on-screen order, cycling with wrap-around.
 *
 * WHY THIS EXISTS (2026-09-05): the 0.1.22 nav trail showed two `tabNext` presses reaching the
 * renderer and doing nothing — both input sources decode the bumpers (GamepadPoller button 4/5,
 * evdev BTN_TL/BTN_TR) and InputBridge exposes `onTab`, but nothing ever subscribed. This is the
 * pure half: which tab a press lands on. App.tsx turns the answer into a route.
 */

/** The routes that are top-bar tabs, in TopBar.tsx's rendering order. `minecraft` is present
 *  only when its feature flag is on (TopBar hides the button otherwise, so it must not be a
 *  bumper stop either). */
export type TabName = 'library' | 'games' | 'minecraft' | 'settings' | 'account';

/** Every route the app has, mapped to the tab it lives under — the same mapping TopBar uses for
 *  its `active` highlight. A nested screen (an app's Detail page, a recipe, a game's details, the
 *  pre-launch interstitial, the login form) counts as its parent tab, so RB from a Detail page
 *  goes to Games, not back to Library. */
const TAB_OF: Record<string, TabName> = {
  library: 'library',
  detail: 'library',
  games: 'games',
  recipe: 'games',
  'game-details': 'games',
  'pre-launch': 'games',
  minecraft: 'minecraft',
  settings: 'settings',
  account: 'account',
  login: 'account',
};

export function tabOrder(opts: { minecraftEnabled: boolean }): TabName[] {
  return opts.minecraftEnabled
    ? ['library', 'games', 'minecraft', 'settings', 'account']
    : ['library', 'games', 'settings', 'account'];
}

/**
 * The tab a bumper press lands on from `routeName`, or null when the route isn't under any tab
 * (unknown route — leave it alone rather than teleporting). A route under a tab that the order
 * doesn't currently contain (Minecraft with its flag off) is treated as sitting before Library,
 * so RB goes to Library and LB wraps to Account.
 */
export function nextTab(
  routeName: string,
  dir: -1 | 1,
  opts: { minecraftEnabled: boolean },
): TabName | null {
  const current = TAB_OF[routeName];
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
