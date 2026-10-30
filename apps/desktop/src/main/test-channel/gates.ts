// The launch lock's gates, one per way main starts something external. Each takes the real action as a function it only
// calls when the lock lets it through, and otherwise answers with the failure an ordinary failed launch gives, so the IPC
// handler in index.ts is `return gate(...)` and nothing can run, or be ignored, before the lock has been asked.
// Tested in gates.test.ts: a blocked gate never calls its action.

/** `launchBlocked` from index.ts: true means refuse (and it has told the channel). */
export type Blocked = (what: string) => boolean;

export function gateLaunchGame<R>(
  blocked: Blocked, installed: { store?: unknown; appId?: unknown } | null | undefined, run: () => Promise<R>,
): Promise<R | { ok: false; reason: 'open-failed' }> {
  return blocked(`${installed?.store}:${installed?.appId}`) ? Promise.resolve({ ok: false, reason: 'open-failed' }) : run();
}

/** Mods Play (button, Steam tile, `--play-mod`): the mods service is not asked at all, so not even its video-mode step runs. */
export function gateModsLaunch<M extends { launch(id: string, modId: string): Promise<unknown> }>(mods: M, blocked: Blocked): M {
  return {
    ...mods,
    launch: (id: string, modId: string) => (blocked(`mod:${modId}`) ? Promise.resolve({ ok: false, reason: 'The mod could not start.' }) : mods.launch(id, modId)),
  };
}

export function gateLaunchExternal<R>(blocked: Blocked, entry: { id?: unknown } | null | undefined, run: () => R): R {
  if (blocked(`external:${entry?.id}`)) throw new Error('The app could not start.');
  return run();
}

export function gateLaunchApp<R>(blocked: Blocked, entry: { id?: unknown } | null | undefined, run: () => R): R {
  if (blocked(`app:${entry?.id}`)) throw new Error('The app could not start.');
  return run();
}

export function gateBenchmarkStart<R>(
  blocked: Blocked, gameSlug: string, run: () => Promise<R>,
): Promise<R | { status: 'refused'; reason: 'runner-unavailable'; detail: string }> {
  return blocked(`benchmark:${gameSlug}`)
    ? Promise.resolve({ status: 'refused', reason: 'runner-unavailable', detail: 'The benchmark could not start.' })
    : run();
}

/** A fix applied before Play changes the game's files for a launch the lock is about to refuse. */
export function gateApplyRecipe<R>(
  blocked: Blocked, input: { recipe?: { id?: unknown } } | null | undefined, run: () => Promise<R>,
): Promise<R | { ok: false; reason: string }> {
  return blocked(`recipe:${input?.recipe?.id}`) ? Promise.resolve({ ok: false, reason: 'The fix could not be applied.' }) : run();
}

export async function gateMinecraftLaunch(blocked: Blocked, run: () => Promise<void>): Promise<void> {
  if (blocked('minecraft')) return;
  await run();
}

// ---- Not launches, but they change Steam or the system, or open a page in the browser: a press that lands wrong on the
// ---- suite's Loadkit must not do these either. Each answers with the shape its handler gives when the action fails.

/** Battle.net's launcher is an app start like any other. */
export function gateLaunchBattleNet<R>(blocked: Blocked, run: () => Promise<R>): Promise<R | { ok: false; reason: string }> {
  return blocked('battlenet') ? Promise.resolve({ ok: false, reason: 'Battle.net could not start.' }) : run();
}

/** `steam://install/<appId>`. */
export function gateSteamInstall<R>(blocked: Blocked, appId: unknown, run: () => Promise<R>): Promise<R | { ok: false; reason: string }> {
  return blocked(`steamInstall:${appId}`) ? Promise.resolve({ ok: false, reason: 'Steam could not be asked to install it.' }) : run();
}

/** The link itself is still made (it is a request to Loadkit's own server); only the browser is not opened. */
export function gateSteamStartLink<R>(blocked: Blocked, openBrowser: boolean, run: (openBrowser: boolean) => Promise<R>): Promise<R> {
  return run(openBrowser && !blocked('browser:steamLink'));
}

/** Adds a Steam shortcut, which may ask for a Steam restart. */
export function gateAddToSteam<R>(
  blocked: Blocked, entry: { id?: unknown } | null | undefined, run: () => Promise<R>,
): Promise<R | { added: false; needsSteamRestart: false; warnings: string[] }> {
  return blocked(`addToSteam:${entry?.id}`)
    ? Promise.resolve({ added: false, needsSteamRestart: false, warnings: ['Steam could not be changed.'] })
    : run();
}

export async function gateRemoveFromSteam(blocked: Blocked, entry: { id?: unknown } | null | undefined, run: () => Promise<void>): Promise<void> {
  if (blocked(`removeFromSteam:${entry?.id}`)) return;
  await run();
}

export function gateInstallChrome<R>(blocked: Blocked, run: () => R): R | { ok: false; error: string } {
  return blocked('installChrome') ? { ok: false, error: 'Chrome could not be installed.' } : run();
}

export function gateInstallApp<R>(
  blocked: Blocked, kind: 'install' | 'update', entry: { id?: unknown } | null | undefined, run: () => Promise<R>,
): Promise<R | { ok: false; error: string }> {
  return blocked(`${kind}App:${entry?.id}`) ? Promise.resolve({ ok: false, error: `The app could not be ${kind === 'install' ? 'installed' : 'updated'}.` }) : run();
}

export async function gateRemoveApp(blocked: Blocked, entry: { id?: unknown } | null | undefined, run: () => Promise<void>): Promise<void> {
  if (blocked(`uninstallApp:${entry?.id}`)) return;
  await run();
}

/** Anything that opens a page in the browser (the account page, a download page): nothing opens, nothing is returned. */
export async function gateOpenPage<R>(blocked: Blocked, page: string, run: () => R | Promise<R>): Promise<R | undefined> {
  if (blocked(`browser:${page}`)) return undefined;
  return run();
}

/** The mods service's own Steam changes (tile, compatibility setting, which may restart Steam) and its page opener. */
export function gateModsExternal<
  M extends {
    addToSteam(modId: string, options?: never): Promise<unknown>;
    removeFromSteam(modId: string, options?: never): Promise<unknown>;
    configureSteam(id: string, modId: string, allowRestart?: boolean): Promise<unknown>;
    openSource(modId: string): Promise<unknown>;
  },
>(mods: M, blocked: Blocked): M {
  return {
    ...mods,
    addToSteam: (modId: string, options?: never) => (blocked(`mod:addToSteam:${modId}`) ? Promise.resolve({ ok: false, reason: 'The tile could not be added to Steam.' }) : mods.addToSteam(modId, options)),
    removeFromSteam: (modId: string, options?: never) => (blocked(`mod:removeFromSteam:${modId}`) ? Promise.resolve({ ok: false, reason: 'The tile could not be removed from Steam.' }) : mods.removeFromSteam(modId, options)),
    configureSteam: (id: string, modId: string, allowRestart?: boolean) => (blocked(`mod:configureSteam:${modId}`) ? Promise.resolve({ ok: false, reason: 'Steam settings could not be changed.' }) : mods.configureSteam(id, modId, allowRestart)),
    openSource: (modId: string) => (blocked(`mod:openSource:${modId}`) ? Promise.reject(new Error('This mod has no web page to open.')) : mods.openSource(modId)),
  };
}
