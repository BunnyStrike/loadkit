import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { CoverArt } from '../components/CoverArt';

function Action({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress?: () => void }) {
  const { ref, focused } = useFocusable({ focusable: !disabled, onEnterPress: onPress });
  return (
    <button ref={ref} disabled={disabled} onClick={onPress}
      className={`focus-ring rounded bg-primary px-4 py-2 disabled:opacity-40 ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

function friendlyErrorNote(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/not implemented/i.test(message) || /linux only/i.test(message)) {
    return 'Not supported on this OS yet — Linux/Steam Deck only for now.';
  }
  return 'Something went wrong. Please try again.';
}

export function Detail({ entry, onBack }: { entry: AppEntry; onBack: () => void }) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'detail-root', trackChildren: true, saveLastFocusedChild: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  const [added, setAdded] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [chrome, setChrome] = useState<'present' | 'missing' | 'n/a'>('n/a');
  const [steamInstalled, setSteamInstalled] = useState(true);
  const [installed, setInstalled] = useState(false);
  const [percent, setPercent] = useState<number | null>(null);
  const installing = percent !== null;
  const isInstallable = entry.runnerType === 'flatpak' || entry.runnerType === 'appimage';

  useEffect(() => {
    if (!window.loadkit) return;
    window.loadkit.getSteamStatus().then((s) => {
      setChrome(s.chrome);
      setSteamInstalled(s.steamInstalled);
      if (!s.steamInstalled) setNote('Steam not found.');
    });
    window.loadkit.isAddedToSteam(entry).then(setAdded);
  }, [entry]);

  useEffect(() => {
    if (!window.loadkit || !isInstallable) return;
    window.loadkit.isInstalled(entry).then(setInstalled).catch(() => {});
  }, [entry, isInstallable]);

  async function onAdd() {
    if (!window.loadkit) return;
    try {
      if (chrome === 'missing') {
        setNote(`${entry.name} needs Chrome for DRM — installing…`);
        await window.loadkit.installChrome();
        setChrome('present');
      }
      const res = await window.loadkit.addToSteam(entry);
      setAdded(res.added);
      setNote(res.needsSteamRestart
        ? 'Added — restart Steam (or return to Desktop and back) to see it.'
        : 'Added to Steam.');
    } catch (err) {
      setNote(friendlyErrorNote(err));
    }
  }

  async function onRemove() {
    if (!window.loadkit) return;
    try {
      await window.loadkit.removeFromSteam(entry);
      setAdded(false);
      setNote('Removed from Steam.');
    } catch (err) {
      setNote(friendlyErrorNote(err));
    }
  }

  async function onLaunch() {
    if (!window.loadkit) return;
    try {
      await window.loadkit.launchExternal(entry);
    } catch (err) {
      setNote(friendlyErrorNote(err));
    }
  }

  async function onInstall() {
    if (!window.loadkit) return;
    const unsub = window.loadkit.onInstallProgress((p) => {
      if (p.id === entry.id) setPercent(p.percent ?? 0);
    });
    setPercent(0);
    try {
      const r = await window.loadkit.installApp(entry);
      if (r.ok) {
        setInstalled(await window.loadkit.isInstalled(entry));
      } else {
        setNote(r.error ?? 'Install failed.');
      }
    } catch (err) {
      setNote(friendlyErrorNote(err));
    } finally {
      setPercent(null);
      unsub();
    }
  }

  async function onUninstall() {
    if (!window.loadkit) return;
    try {
      await window.loadkit.uninstallApp(entry);
      setInstalled(await window.loadkit.isInstalled(entry));
    } catch (err) {
      setNote(friendlyErrorNote(err));
    }
  }

  async function onLaunchApp() {
    if (!window.loadkit) return;
    try {
      await window.loadkit.launchApp(entry);
    } catch (err) {
      setNote(friendlyErrorNote(err));
    }
  }

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell flex gap-8">
        <CoverArt name={entry.name} src={entry.coverUrl} className="aspect-[2/3] w-64 shrink-0 rounded-lg" />
        <div>
          <h1 className="text-3xl font-bold">{entry.name}</h1>
          <p className="mt-1 opacity-70">{entry.category}{entry.subCategory ? ` · ${entry.subCategory}` : ''}</p>
          <div className="mt-6 flex gap-3">
            {isInstallable ? (
              <>
                {installing ? null
                  : installed
                    ? (
                      <>
                        <Action label="Launch" onPress={onLaunchApp} />
                        <Action label="Uninstall" onPress={onUninstall} />
                      </>
                    )
                    : <Action label="Install" onPress={onInstall} />}
                <Action label="Back" onPress={onBack} />
              </>
            ) : (
              <>
                {added
                  ? <Action label="Remove from Steam" onPress={onRemove} />
                  : <Action label="Add to Steam" onPress={onAdd} disabled={!steamInstalled} />}
                <Action label="Launch" onPress={onLaunch} disabled={!steamInstalled} />
                <Action label="Back" onPress={onBack} />
              </>
            )}
          </div>
          {isInstallable && installing && <p className="mt-3 opacity-80">Installing… {percent}%</p>}
          {note && <p className="mt-3 opacity-80">{note}</p>}
        </div>
      </div>
    </FocusProvider>
  );
}
