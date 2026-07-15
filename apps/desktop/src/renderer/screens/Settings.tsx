import { useEffect } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { DisplayMode } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { manualModeAtom, displayModeAtom, modalityAtom, platformAtom } from '../input/inputMode';

const OPTIONS: Array<{ label: string; value: 'auto' | DisplayMode }> = [
  { label: 'Auto', value: 'auto' }, { label: 'Desktop', value: 'desktop' },
  { label: 'Handheld', value: 'handheld' }, { label: 'TV', value: 'tv' },
];

function ModeButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return <button ref={ref} onClick={onPress}
    className={`focus-ring rounded bg-surface px-4 py-2 ${focused ? 'is-focused' : ''}`}>{label}</button>;
}

function BackButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return <button ref={ref} onClick={onPress}
    className={`focus-ring rounded bg-surface px-4 py-2 ${focused ? 'is-focused' : ''}`}>Back</button>;
}

export function Settings({ onBack }: { onBack?: () => void } = {}) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'settings-root', trackChildren: true, saveLastFocusedChild: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);
  const [, setManual] = useAtom(manualModeAtom);
  const mode = useAtomValue(displayModeAtom);
  const modality = useAtomValue(modalityAtom);
  const platform = useAtomValue(platformAtom);
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell">
        <h1 className="mb-4 text-2xl font-bold">Settings</h1>
        <dl className="mb-6 grid grid-cols-[10rem_auto] gap-y-1">
          <dt className="opacity-60">OS</dt><dd>{platform.os}</dd>
          <dt className="opacity-60">Steam Deck</dt><dd>{String(platform.isSteamDeck)}</dd>
          <dt className="opacity-60">Game Mode</dt><dd>{String(platform.isGameMode)}</dd>
          <dt className="opacity-60">Input</dt><dd>{modality}</dd>
          <dt className="opacity-60">Display mode</dt><dd data-testid="detected-mode">{mode}</dd>
        </dl>
        <div className="mb-6 flex gap-3">
          {OPTIONS.map((o) => <ModeButton key={o.value} label={o.label} onPress={() => setManual(o.value)} />)}
        </div>
        {onBack && (
          <div className="flex gap-3">
            <BackButton onPress={onBack} />
          </div>
        )}
      </div>
    </FocusProvider>
  );
}
