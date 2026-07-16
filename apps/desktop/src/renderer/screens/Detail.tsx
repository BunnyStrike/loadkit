import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';

function Action({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress?: () => void }) {
  const { ref, focused } = useFocusable({ focusable: !disabled, onEnterPress: onPress });
  return (
    <button ref={ref} disabled={disabled} onClick={onPress}
      className={`focus-ring rounded bg-primary px-4 py-2 disabled:opacity-40 ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

export function Detail({ entry, onBack }: { entry: AppEntry; onBack: () => void }) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'detail-root', trackChildren: true, saveLastFocusedChild: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  const [added, setAdded] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [chrome, setChrome] = useState<'present' | 'missing' | 'n/a'>('n/a');

  useEffect(() => {
    if (!window.loadkit) return;
    window.loadkit.getSteamStatus().then((s) => setChrome(s.chrome));
    window.loadkit.isAddedToSteam(entry).then(setAdded);
  }, [entry]);

  async function onAdd() {
    if (!window.loadkit) return;
    if (chrome === 'missing') {
      setNote('Netflix needs Chrome for DRM. Installing…');
      await window.loadkit.installChrome();
      setChrome('present');
    }
    const res = await window.loadkit.addToSteam(entry);
    setAdded(res.added);
    setNote(res.needsSteamRestart
      ? 'Added — restart Steam (or return to Desktop and back) to see it.'
      : 'Added to Steam.');
  }

  async function onRemove() {
    if (!window.loadkit) return;
    await window.loadkit.removeFromSteam(entry);
    setAdded(false);
    setNote('Removed from Steam.');
  }

  function onLaunch() {
    if (!window.loadkit) return;
    window.loadkit.launchExternal(entry);
  }

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell flex gap-8">
        <div className="aspect-[2/3] w-64 shrink-0 rounded-lg bg-black/40" aria-hidden />
        <div>
          <h1 className="text-3xl font-bold">{entry.name}</h1>
          <p className="mt-1 opacity-70">{entry.category}{entry.subCategory ? ` · ${entry.subCategory}` : ''}</p>
          <div className="mt-6 flex gap-3">
            {added
              ? <Action label="Remove from Steam" onPress={onRemove} />
              : <Action label="Add to Steam" onPress={onAdd} />}
            <Action label="Launch" onPress={onLaunch} />
            <Action label="Back" onPress={onBack} />
          </div>
          {note && <p className="mt-3 opacity-80">{note}</p>}
        </div>
      </div>
    </FocusProvider>
  );
}
