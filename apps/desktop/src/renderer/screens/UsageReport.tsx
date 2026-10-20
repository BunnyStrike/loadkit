import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';
import { KEEP_ON, TURN_OFF, USAGE_REPORT_BODY, USAGE_REPORT_TITLE } from '@shared/telemetry';
import { FocusButton } from '../components/FocusButton';
import { Screen } from '../components/Screen';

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
          <FocusButton size="lg" focusKey="usage-keep" variant="primary" onPress={() => void choose(true)}>{KEEP_ON}</FocusButton>
          <FocusButton size="lg" focusKey="usage-off" onPress={() => void choose(false)}>{TURN_OFF}</FocusButton>
        </div>
        {error && <p className="mt-4 text-[0.85em] text-danger">Could not save your choice: {error}</p>}
      </Screen>
    </FocusProvider>
  );
}
