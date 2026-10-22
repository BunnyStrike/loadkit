import { useEffect, useState } from 'react';
import { StoreRow } from './StoreRow';

/** Shown only when the Battle.net launcher is installed on this device. */
export function BattleNetRow({ autoFocusPrimary }: { autoFocusPrimary?: boolean }) {
  const [installed, setInstalled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    window.loadkit?.battleNetStatus?.().then((s) => { if (live) setInstalled(s.supported && s.installed); }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (!installed) return null;
  const open = async () => {
    setError(null);
    try {
      const result = await window.loadkit.openBattleNet();
      if (!result.ok) setError('Could not open Battle.net. Open the launcher directly and try again.');
    } catch { setError('Could not open Battle.net. Try again.'); }
  };
  return <StoreRow store="battlenet" label="Battle.net" focusKey="battlenet" statusLine="Found on this device. Opens the launcher."
    chip={{ tone: 'neutral', label: 'Detected' }} primary={{ label: 'Open Battle.net', variant: 'secondary', onPress: () => void open() }}
    actions={[]} alert={error ?? undefined} autoFocusPrimary={autoFocusPrimary} />;
}
