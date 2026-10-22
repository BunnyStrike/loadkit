import type { DeveloperStatus } from '@shared/types';
import { FocusButton } from '../FocusButton';

export const DEVELOPER_HIDE_FOCUS_KEY = 'settings-developer-hide';

/** The Developer settings pane. Task 1 is the shell: access is always off and the one control
 *  hides the section again. Later tasks add the switch, keys, DevTools and logs above it. */
export function DeveloperSection({ status, onHide }: { status: DeveloperStatus | null; onHide: () => void }) {
  return (
    <section aria-label="Developer" className="rounded-tile border border-line bg-surface/80 p-5">
      <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Developer</h2>
      <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
        {status?.access.on ? 'Developer access is on.' : 'Developer access is off'}
      </p>
      <FocusButton focusKey={DEVELOPER_HIDE_FOCUS_KEY} scrollOnFocus onPress={onHide}>Hide developer settings</FocusButton>
    </section>
  );
}
