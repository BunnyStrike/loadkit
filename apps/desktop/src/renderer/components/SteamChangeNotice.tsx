import { useEffect, useState } from 'react';
import { STEAM_CHANGE_COPY, type SteamChangeResult } from '@shared/mods';
import { FocusButton } from './FocusButton';

/**
 * What the last Steam restart (Loadkit changing Steam's own settings) left behind, shown wherever the app opens, until the person
 * dismisses it. Loadkit relaunches onto Home, not onto the page that asked, so the outcome cannot live on that page. A failure
 * is an alert; the success is a status. Only a dismissal tells main to forget it, so a notice nobody saw is shown again.
 */
export function SteamChangeNotice({ onDismissed }: { onDismissed: () => void }) {
  const [result, setResult] = useState<SteamChangeResult | null>(null);
  useEffect(() => {
    const mods = window.loadkit?.mods;
    if (!mods?.steamChangeResult) return;
    let live = true;
    void mods.steamChangeResult().then((r) => { if (live && r) setResult(r); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  if (!result) return null;
  const dismiss = () => {
    void window.loadkit.mods.dismissSteamChangeResult();
    setResult(null);
    onDismissed();
  };
  const text = result.ok ? STEAM_CHANGE_COPY.success : (result.reason ?? STEAM_CHANGE_COPY.failure);
  return (
    <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-3 rounded-sm2 border border-line px-3 py-2">
      <p role={result.ok ? 'status' : 'alert'} className={`flex-1 ${result.ok ? 'text-fg' : 'text-danger'}`}>{text}</p>
      <FocusButton focusKey="steam-change-dismiss" variant="ghost" onPress={dismiss}>Dismiss</FocusButton>
    </div>
  );
}
