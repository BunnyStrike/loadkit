import { FocusButton } from './FocusButton';
import { useTabHandler } from '../input/tabHandlers';

/** The tabs on a game's page. Mods is only passed when the game has mods; Benchmark and Guides
 *  only when there is something behind them. */
export type GameTabId = 'overview' | 'fixes' | 'mods' | 'benchmark' | 'guides' | 'settings';
export interface GameTabDef { id: GameTabId; label: string; count?: number }

export const gameTabFocusKey = (id: string): string => `game-details::tab::${id}`;

/**
 * The tab row under a game's hero. Each tab is a FocusButton, so the D-pad walks the row
 * (left/right) and down drops into the panel by geometry, like every other row in Loadkit.
 * L1/R1 (and `[` / `]`) move to the previous / next tab while this row is mounted, wrapping
 * around; the page-level bumper handler (top-level tabs) takes over again when it goes away.
 *
 * A row of one is a label, not a choice, so it renders nothing.
 */
export function GameTabs({ tabs, active, onChange }: {
  tabs: GameTabDef[]; active: GameTabId; onChange: (id: GameTabId) => void;
}) {
  // Only own the bumpers when there is a row to move along; a single-tab page leaves L1/R1 and
  // `[` `]` to the top-level tabs.
  useTabHandler((dir) => {
    const at = Math.max(0, tabs.findIndex((t) => t.id === active));
    onChange(tabs[(at + dir + tabs.length) % tabs.length].id);
  }, tabs.length > 1);
  if (tabs.length < 2) return null;
  return (
    <nav aria-label="Game sections" className="mt-5 flex flex-wrap gap-1 border-b border-line">
      {tabs.map((t) => {
        const on = t.id === active;
        return (
          <FocusButton key={t.id} focusKey={gameTabFocusKey(t.id)} variant="ghost" current={on}
            onPress={() => onChange(t.id)}
            className={`-mb-px gap-[0.5em] rounded-b-none border-b-2 font-display text-[0.82em] font-medium uppercase
              ${on ? 'border-accent text-fg' : 'border-transparent text-muted'}`}>
            {t.label}
            {t.count !== undefined ? (
              <span data-testid={`game-tab-count-${t.id}`}
                className="rounded-full bg-surface-2 px-[0.6em] text-[0.85em] normal-case text-muted-2">{t.count}</span>
            ) : null}
          </FocusButton>
        );
      })}
    </nav>
  );
}
