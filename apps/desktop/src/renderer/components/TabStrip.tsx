import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useHoverFocus } from '../lib/useHoverFocus';

export interface TabDef { id: string; label: string }

/**
 * A row of tabs for ONE subject — today the installed-game page, where the game's own surfaces
 * (its fixes and mods, its benchmark) live side by side instead of stacking into one long
 * scroll. Steam's shape: the top nav holds a small fixed set of destinations, and everything
 * about a single game hangs off that game's page, so the nav never has to grow to hold a new
 * per-game capability.
 *
 * NO CUSTOM KEY HANDLING, deliberately. Each tab is an ordinary Norigin focusable in a flex
 * row, so D-pad left/right walks the strip and DOWN drops into the panel purely by geometry —
 * the same way every other row in this app already works. Claiming the bumpers here would have
 * fought `lib/tabs.ts`, which already owns LB/RB for the TOP-level tabs; two different meanings
 * for one button is how a controller UI becomes unlearnable.
 *
 * Each tab is its own component (`Tab` below) so its `useFocusable` and its DOM element are
 * created and destroyed together. A hook that outlives its element registers a focusable with
 * no node, which sits at layout (0,0) "above" everything for UP — that is the exact defect that
 * produced 164 node-less focusables and killed the D-pad in 0.1.23, and a row of conditionally
 * rendered tabs is precisely that shape.
 */
export function TabStrip({ tabs, active, onSelect, focusKeyPrefix }: {
  tabs: TabDef[];
  active: string;
  onSelect: (id: string) => void;
  /** Names each tab's focusable, e.g. `game-details::tab` → `game-details::tab::fixes`.
   *  Without it Norigin auto-generates `sn:focusable-item-1085`, and a diagnostics trail pulled
   *  off a device then shows an opaque number where it could have named the control — which is
   *  the difference between reading a trail and inferring from one. Optional so a caller with
   *  one strip on screen need not invent a namespace. */
  focusKeyPrefix?: string;
}) {
  // A strip of one is not a choice, it is a label — and a label that looks pressable is worse
  // than no strip at all. This is the COMMON case, not an edge case: an installed game with no
  // catalog match has no benchmark target, so it has exactly one panel.
  if (tabs.length < 2) return null;
  return (
    <div role="tablist" className="mt-5 flex gap-1 border-b border-line">
      {tabs.map((t) => (
        <Tab key={t.id} tab={t} active={t.id === active} onSelect={onSelect}
          focusKey={focusKeyPrefix ? `${focusKeyPrefix}::${t.id}` : undefined} />
      ))}
    </div>
  );
}

function Tab({ tab, active, onSelect, focusKey: key }: {
  tab: TabDef; active: boolean; onSelect: (id: string) => void; focusKey?: string;
}) {
  const { ref, focused, focusKey } = useFocusable({ focusKey: key, onEnterPress: () => onSelect(tab.id) });
  const onHoverFocus = useHoverFocus(focusKey);
  return (
    <button
      ref={ref as React.RefObject<HTMLButtonElement>}
      type="button"
      role="tab"
      aria-selected={active}
      data-focusable="true"
      onClick={() => onSelect(tab.id)}
      onMouseEnter={onHoverFocus}
      className={`focus-ring -mb-px rounded-t-sm2 border-b-2 px-4 py-2 font-display text-[0.82em]
        font-medium uppercase tracking-wide transition-colors
        ${active ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}
        ${focused ? 'is-focused' : ''}`}
    >
      {tab.label}
    </button>
  );
}
