import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { DeveloperStatus } from '@shared/types';
import { minutesLeft, useNow } from '../lib/useDeveloperClock';

export const DEVELOPER_BADGE_FOCUS_KEY = 'topbar::developer';

/** "Developer access on · N min" in the top bar while developer access is on, or "DevTools on"
 *  while only the DevTools port is live. Renders nothing otherwise. Pressing it opens
 *  Settings → Developer. */
export function DeveloperBadge({ status, onPress }: { status: DeveloperStatus; onPress: () => void }) {
  // Hooks (and the focusable registration) live in the inner component, so a hidden badge never registers a ghost focus target.
  if (!status.access.on && !status.devtools.live) return null;
  return <Badge status={status} onPress={onPress} />;
}

function Badge({ status, onPress }: { status: DeveloperStatus; onPress: () => void }) {
  const now = useNow();
  const { ref, focused } = useFocusable({ focusKey: DEVELOPER_BADGE_FOCUS_KEY, onEnterPress: onPress });
  const { access } = status;
  // A stuck unit (error set) or a spent clock has no honest countdown.
  const mins = access.on && access.endsAt !== undefined && !access.error ? minutesLeft(access.endsAt, now) : null;
  const text = access.on ? (mins ? `Developer access on · ${mins} min` : 'Developer access on') : 'DevTools on';
  return (
    <button ref={ref} type="button" onClick={onPress} data-testid="developer-badge" data-focusable="true"
      className={`focus-ring rounded-full border border-warn/60 bg-warn/10 px-3 py-1 font-display text-[0.72em] font-semibold uppercase tracking-wider text-warn ${focused ? 'is-focused' : ''}`}>
      {text}
    </button>
  );
}
