import type { ReactNode } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';
import { FocusButton } from './FocusButton';

export type SettingsSectionId = 'display' | 'storage' | 'updates' | 'privacy' | 'beta' | 'device' | 'developer';

export const SETTINGS_SECTIONS: Array<{ id: SettingsSectionId; label: string }> = [
  { id: 'display', label: 'Display & controls' },
  { id: 'storage', label: 'Storage' },
  { id: 'updates', label: 'Updates' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'beta', label: 'Beta features' },
  { id: 'device', label: 'This device' },
  { id: 'developer', label: 'Developer' },
];

export const SETTINGS_NAV_KEY = 'settings-nav';
export const SETTINGS_PANE_KEY = 'settings-pane';
export const settingsNavItemKey = (id: SettingsSectionId | 'quit') => `settings-nav-${id}`;

const SELECTED = 'data-[selected=true]:!border-accent data-[selected=true]:text-accent';

/** The Settings section list. D-pad Right always hands focus to the pane, whatever the
 *  geometry says, so a tall nav next to a short pane can never strand the cursor. */
export function SettingsSectionNav({ current, onSelect, onQuit, quitHint, showDeveloper = false }: {
  current: SettingsSectionId; onSelect: (id: SettingsSectionId) => void; onQuit: () => void; quitHint?: ReactNode;
  /** The Developer entry exists only after the hidden unlock (and only on Linux). */
  showDeveloper?: boolean;
}) {
  const { ref, focusKey } = useFocusable({ focusKey: SETTINGS_NAV_KEY, trackChildren: true, saveLastFocusedChild: true });
  // Norigin only asks the FOCUSED node about an arrow press, so every item carries the rule.
  const toPane = (direction: string): boolean => {
    if (direction !== 'right') return true;
    // Only redirect when the pane has something to focus (Updates with nothing ready has none);
    // otherwise stay put rather than focusing an unfocusable container.
    if (document.querySelector('[data-settings-pane] [data-focusable="true"]')) setFocus(SETTINGS_PANE_KEY);
    return false;
  };
  return (
    <FocusProvider value={focusKey}>
      <nav ref={ref} aria-label="Settings sections" className="flex flex-col gap-1">
        {SETTINGS_SECTIONS.filter((s) => s.id !== 'developer' || showDeveloper).map((s) => (
          <FocusButton key={s.id} focusKey={settingsNavItemKey(s.id)} testId={`settings-nav-${s.id}`} variant="ghost"
            selected={current === s.id} pressed={current === s.id} scrollOnFocus
            onArrowPress={toPane} className={`!w-full !justify-start text-left ${SELECTED}`} onPress={() => onSelect(s.id)}>
            {s.label}
          </FocusButton>
        ))}
        {/* Quit sits apart: the one way out in Game Mode that is not Steam's overlay. */}
        <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
          <FocusButton focusKey={settingsNavItemKey('quit')} testId="settings-nav-quit" variant="danger" scrollOnFocus onArrowPress={toPane} onPress={onQuit}>
            Quit Loadkit
          </FocusButton>
          {quitHint}
        </div>
      </nav>
    </FocusProvider>
  );
}
