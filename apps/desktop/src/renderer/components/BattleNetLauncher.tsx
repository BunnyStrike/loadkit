import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
export function BattleNetLauncher() {
  const [state, setState] = useState<{ supported: boolean; installed: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    window.loadkit?.battleNetStatus?.().then(value => { if (live) setState(value); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const open = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const current = await window.loadkit.battleNetStatus(); setState(current);
      if (current.installed) {
        const result = await window.loadkit.openBattleNet();
        if (!result.ok) setError('Could not open Battle.net. Open the launcher directly and try again.');
      } else await window.loadkit.getBattleNet();
    } catch { setError('Could not open Battle.net. Try again.'); }
    finally { setBusy(false); }
  };
  if (!state?.supported) return null;
  return <LauncherControl installed={state.installed} busy={busy} error={error} open={open} />;
}
function LauncherControl({ installed, busy, error, open }: { installed: boolean; busy: boolean; error: string; open(): Promise<void> }) {
  const { ref, focused, focusKey } = useFocusable({ focusKey: 'games-battlenet', onEnterPress: () => { void open(); }, onFocus: useFocusScroll() });
  const hover = useHoverFocus(focusKey);
  return <div>
    <button ref={ref} type="button" data-focusable="true" onMouseEnter={hover} onClick={() => { void open(); }} aria-disabled={busy}
      className={`focus-ring rounded-sm2 border border-line bg-surface px-4 py-2 text-[0.8em] text-fg ${focused ? 'is-focused' : ''}`}>
      {installed ? 'Open Battle.net' : 'Get Battle.net'}
    </button>
    {error && <p role="status" className="mt-1 max-w-[24rem] text-[0.75em] text-muted">{error}</p>}
  </div>;
}
