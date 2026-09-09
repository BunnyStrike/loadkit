import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';
import { KEEP_ON, TURN_OFF, USAGE_REPORT_BODY, USAGE_REPORT_TITLE } from '@shared/telemetry';
import { Screen } from '../components/Screen';

function Choice({ id, label, primary, onPress }: { id: string; label: string; primary?: boolean; onPress: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: `usage-${id}`, onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 px-6 py-3 font-display text-[0.9em] font-semibold uppercase tracking-wide transition-colors
        ${primary ? 'bg-accent text-accent-ink' : 'border border-line-strong bg-surface text-fg hover:bg-surface-2'} ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

/** Shown once, before Home, until the user answers. Nothing is sent until then. Optimism is wrong
 *  here: the choice is reported to the app only after main confirms it was saved. */
export function UsageReport({ onDecided }: { onDecided: (enabled: boolean) => void }) {
  const { ref, focusKey } = useFocusable({ focusKey: 'usage-report', trackChildren: true, forceFocus: true });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setFocus('usage-keep'); }, []);
  const choose = async (on: boolean) => {
    const res = await window.loadkit.telemetry.decide(on);
    if (res.ok) onDecided(on);
    else setError(res.error);
  };
  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="reading" align="center" className="max-w-2xl">
        <h1 className="font-display text-[2em] font-bold leading-tight tracking-tight">{USAGE_REPORT_TITLE}</h1>
        {USAGE_REPORT_BODY.map((p) => <p key={p} className="mt-4 text-[0.95em] leading-relaxed text-muted">{p}</p>)}
        <div className="mt-8 flex gap-4">
          <Choice id="keep" label={KEEP_ON} primary onPress={() => void choose(true)} />
          <Choice id="off" label={TURN_OFF} onPress={() => void choose(false)} />
        </div>
        {error && <p className="mt-4 text-[0.85em] text-danger">Could not save your choice: {error}</p>}
      </Screen>
    </FocusProvider>
  );
}
