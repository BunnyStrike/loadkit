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
