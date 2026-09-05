import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { MinecraftState, PrismInstance, Tile } from '@shared/minecraft';
import { FocusProvider } from '../lib/FocusProvider';

/** Same composite-key shape as `pins.ts`'s `tileKey`, and the same idea as the Games screen's
 *  `compositeId`: namespace + a unique id. `instanceId` is the DIRECTORY name, which is unique
 *  even when two instances share a display name — so React keys never collide here. */
function tileKey(tile: Tile): string {
  const t = tile.target;
  if (t.kind === 'world') return `${tile.instanceId}::world::${t.world}`;
  if (t.kind === 'server') return `${tile.instanceId}::server::${t.address}`;
  return `${tile.instanceId}::instance`;
}

/**
 * Which instances need their directory shown to be told apart.
 *
 * Prism does NOT keep display names unique: the operator's Steam Machine holds two instances both
 * named `26.2`, in directories `26.2` and `26.2(1)` (Prism's auto-suffix). A list that shows only
 * the name gives two identical rows, and pinning one is a coin flip.
 *
 * Returns only the COLLIDING names, so the directory appears exactly when it carries information
 * and the common case stays uncluttered.
 */
export function collidingNames(instances: PrismInstance[]): Set<string> {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const i of instances) {
    if (seen.has(i.name)) dupes.add(i.name);
    seen.add(i.name);
  }
  return dupes;
}

function Action({ label, onPress, hint }: { label: string; onPress: () => void; hint?: string }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 border border-line bg-surface px-4 py-2 text-left
        font-display text-[0.82em] text-fg transition-colors hover:border-line-strong ${focused ? 'is-focused' : ''}`}>
      {label}
      {hint && <span className="ml-2 text-[0.9em] text-muted">{hint}</span>}
    </button>
  );
}

function Notice({ title, body }: { title: string; body?: string }) {
  return (
    <section className="rounded-tile border border-line bg-surface/40 p-6">
      <h2 className="font-display text-[1.05em] font-semibold text-fg">{title}</h2>
      {body && <p className="mt-2 text-[0.85em] text-muted">{body}</p>}
    </section>
  );
}

const STALE_LABEL: Record<'instance-missing' | 'world-missing', string> = {
  'instance-missing': 'Instance no longer exists',
  'world-missing': 'World no longer exists',
};

export function Minecraft({ state, onPin, onUnpin, onLaunch }: {
  state: MinecraftState;
  onPin: (tile: Tile) => void;
  onUnpin: (key: string) => void;
  onLaunch: (tile: Tile) => void;
}) {
  const { ref, focusKey } = useFocusable({ trackChildren: true, saveLastFocusedChild: true, forceFocus: true });
  const dupes = collidingNames(state.instances);

  if (state.status !== 'ok') {
    // Each status has a DIFFERENT fix, so each gets different words. Collapsing them into one
    // "Minecraft unavailable" would send the operator to the wrong remedy.
    const notice = state.status === 'prism-not-installed'
      ? { title: 'Install Prism Launcher to play Minecraft', body: 'Prism manages Minecraft versions and worlds. Install it from the Games shelf, then come back.' }
      : state.status === 'never-launched'
        ? { title: 'Open Prism once to get started', body: state.message }
        : { title: 'Could not read your Minecraft instances', body: state.message };
    return (
      <FocusProvider value={focusKey}>
        <div ref={ref} className="app-shell screen-in max-w-3xl px-shell pt-7">
          <h1 className="mb-6 font-display text-[2.1em] font-bold leading-none tracking-tight">Minecraft</h1>
          <Notice title={notice.title} body={notice.body} />
        </div>
      </FocusProvider>
    );
  }

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell screen-in max-w-3xl px-shell pt-7">
        <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Minecraft</h1>
        <p className="mb-8 mt-2 text-[0.85em] text-muted">
          Your Prism instances and worlds. Pin one to get its own tile in Steam.
        </p>

        {!state.canPinToSteam && (
          <p className="mb-5 text-[0.82em] text-muted">
            Pinning to Steam is Linux-only, so it is unavailable on this machine. You can still launch from here.
          </p>
        )}

        {state.tiles.length > 0 && (
          <section className="mb-6">
            <h2 className="mb-3 font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Pinned</h2>
            <ul className="space-y-2">
              {state.tiles.map(({ tile, stale }) => (
                <li key={tileKey(tile)} className="flex items-center justify-between gap-3">
                  <span className="text-[0.85em] text-fg">
                    {tile.name}
                    {/* A stale pin is KEPT and labelled, never silently dropped — the player
                        chose it, and a vanished tile reads as a bug. */}
                    {stale && <span className="ml-2 text-[0.9em] text-muted">{STALE_LABEL[stale]}</span>}
                  </span>
                  <Action label="Unpin" onPress={() => onUnpin(tileKey(tile))} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {state.instances.length === 0
          ? <Notice title="No instances yet" body="Create one in Prism, then come back." />
          : state.instances.map((instance) => (
            <section key={instance.id} className="mb-5 rounded-tile border border-line bg-surface/40 p-6">
              <h2 className="font-display text-[1.05em] font-semibold text-fg">
                {instance.name}
                {/* Shown only when another instance shares this display name. */}
                {dupes.has(instance.name) && (
                  <span className="ml-2 font-normal text-[0.8em] text-muted">{instance.id}</span>
                )}
              </h2>
              <div className="mt-3 flex flex-wrap gap-2">
                <Action label="Launch" onPress={() => onLaunch({ instanceId: instance.id, name: instance.name, target: { kind: 'instance' } })} />
                {state.canPinToSteam && (
                  <Action label="Pin to Steam" onPress={() => onPin({ instanceId: instance.id, name: instance.name, target: { kind: 'instance' } })} />
                )}
              </div>
              {instance.worlds.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {instance.worlds.map((world) => (
                    <li key={world} className="flex items-center justify-between gap-3">
                      <span className="text-[0.85em] text-fg">{world}</span>
                      <span className="flex gap-2">
                        <Action label="Play" onPress={() => onLaunch({ instanceId: instance.id, name: world, target: { kind: 'world', world } })} />
                        {state.canPinToSteam && (
                          <Action label="Pin" onPress={() => onPin({ instanceId: instance.id, name: world, target: { kind: 'world', world } })} />
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
      </div>
    </FocusProvider>
  );
}

/**
 * Route container: owns the IPC round-trip so `Minecraft` above stays a pure render of state.
 *
 * Only mounted when `useFlag('minecraftTiles')` is on. That is not merely cosmetic: with the flag
 * off, main never REGISTERS the `loadkit:minecraft:*` handlers, so every call here would reject.
 * The renderer gate and the main gate are two halves of the same decision.
 */
export function MinecraftRoute() {
  const [state, setState] = useState<MinecraftState | null>(null);

  useEffect(() => { void window.loadkit.minecraft.state().then(setState); }, []);

  if (!state) return <div className="app-shell screen-in max-w-3xl px-shell pt-7 text-muted">Loading…</div>;
  return (
    <Minecraft
      state={state}
      onPin={(tile) => { void window.loadkit.minecraft.pin(tile).then(setState); }}
      onUnpin={(key) => { void window.loadkit.minecraft.unpin(key).then(setState); }}
      onLaunch={(tile) => { void window.loadkit.minecraft.launch(tile); }}
    />
  );
}
