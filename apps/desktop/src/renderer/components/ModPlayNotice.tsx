import { useEffect } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { useAtom } from 'jotai';
import { modPlayNoticeAtom } from '../lib/modPlay';
import { FocusButton } from './FocusButton';

const DISMISS_FOCUS_KEY = 'mod-play-notice-dismiss';

/** What a Steam tile's request to play a mod ran into before it could reach a page (for instance, Half-Life is not installed). Shown on any
 *  screen until dismissed; the controller lands on Dismiss so the person is never left looking at a notice they cannot reach. */
export function ModPlayNotice({ onDismissed }: { onDismissed: () => void }) {
  const [notice, setNotice] = useAtom(modPlayNoticeAtom);
  useEffect(() => {
    if (notice) setFocus(DISMISS_FOCUS_KEY);
  }, [notice]);
  if (!notice) return null;
  return (
    <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-3 rounded-sm2 border border-line px-3 py-2">
      <p role="status" className="flex-1 text-fg">{notice}</p>
      <FocusButton focusKey={DISMISS_FOCUS_KEY} variant="ghost" onPress={() => { setNotice(''); onDismissed(); }}>Dismiss</FocusButton>
    </div>
  );
}
