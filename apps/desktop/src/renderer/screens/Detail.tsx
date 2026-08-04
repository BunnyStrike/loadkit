import { useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import type { BenchmarkTarget } from '@shared/bench-types';
import { FocusProvider } from '../lib/FocusProvider';
import { CoverArt } from '../components/CoverArt';
import { platformAtom } from '../input/inputMode';
// Benchmark affordance (Task 7) — see BenchmarkAffordance's own doc comment for why "no target,
// or macOS" renders as ABSENT rather than a disabled button, and why its data-fetching lives
// entirely inside that component rather than here.
import { BenchmarkAffordance, Benchmark } from './Benchmark';

function Action({ label, disabled, onPress, variant = 'secondary' }: {
  label: string; disabled?: boolean; onPress?: () => void; variant?: 'primary' | 'secondary';
}) {
  const { ref, focused } = useFocusable({ focusable: !disabled, onEnterPress: onPress });
  const styles = variant === 'primary'
    ? 'bg-accent text-accent-ink hover:brightness-110 shadow-[0_0_20px_-4px_var(--accent-glow)]'
    : 'border border-line-strong bg-surface text-fg hover:bg-surface-2';
  return (
    <button ref={ref} disabled={disabled} onClick={onPress}
      className={`focus-ring rounded-sm2 px-5 py-2.5 font-display text-[0.82em] font-semibold uppercase tracking-wide
        transition disabled:opacity-40 ${styles} ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

function subtitle(entry: AppEntry): string {
  if (entry.runnerType === 'flatpak') return `Flatpak${entry.installSource ? ` · ${entry.installSource}` : ''}`;
  if (entry.runnerType === 'appimage') return 'AppImage';
  return 'Streaming shortcut · opens in your browser, add it to Steam to launch from Game Mode';
}

function friendlyErrorNote(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/not implemented/i.test(message) || /linux only/i.test(message)) {
    return 'Not supported on this OS yet — Linux/Steam Deck only for now.';
  }
  return 'Something went wrong. Please try again.';
}

export function Detail({ entry, onBack, favorited, onToggleFavorite }: {
  entry: AppEntry; onBack: () => void; favorited?: boolean; onToggleFavorite?: (on: boolean) => void;
}) {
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

  // Benchmark affordance (Task 7). `entry.id` doubles as the game's slug (AppEntry.id and
  // GameEntry.id are both `doc.slug` on the backend — see targets.ts's findTargetForSlug doc
  // comment), which is what BenchmarkTarget.gameSlug matches against; Detail never needs a Steam
  // app id itself. `benchTarget` is set once BenchmarkAffordance resolves one to exist. The
  // conditional screen-swap this powers happens at the very end of this component (after every
  // hook below has been called unconditionally on every render — see the comment down there for
  // why it can't happen here instead).
  const platformOs = useAtomValue(platformAtom).os;
  const [benchTarget, setBenchTarget] = useState<BenchmarkTarget | null>(null);
  const [benchmarking, setBenchmarking] = useState(false);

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
      window.loadkit.recordLaunch(entry.id).catch(() => {});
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
      window.loadkit.recordLaunch(entry.id).catch(() => {});
    } catch (err) {
      setNote(friendlyErrorNote(err));
    }
  }

  // Screen-swap, not a route change (App.tsx owns no benchmark route — see Benchmark.tsx's own
  // doc comment) — placed after every hook above has run unconditionally on every render, so
  // this conditional early return can never change the number/order of hooks this component
  // calls between renders.
  if (benchmarking && benchTarget) {
    return <Benchmark target={benchTarget} gameName={entry.name} onBack={() => setBenchmarking(false)} />;
  }

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell relative min-h-full">
        {/* cinematic backdrop derived from the cover */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
          <CoverArt name={entry.name} src={entry.coverUrl}
            className="absolute -inset-[12%] scale-110 opacity-25 blur-3xl" />
          <div className="absolute inset-0 bg-gradient-to-t from-bg via-[rgba(11,13,17,0.86)] to-[rgba(11,13,17,0.55)]" />
        </div>

        <div className="screen-in relative z-10 flex gap-10 px-shell pt-7">
          <div className="shrink-0">
            <CoverArt name={entry.name} src={entry.coverUrl}
              className="aspect-[2/3] w-60 rounded-tile border border-line-strong shadow-[0_24px_60px_-16px_rgba(0,0,0,0.8)]" />
          </div>

          <div className="max-w-xl pt-1">
            <div className="mb-3 flex items-center gap-2">
              <span className="rounded-full border border-line bg-surface/70 px-2.5 py-0.5 text-[0.66em] font-medium uppercase tracking-wider text-muted">
                {entry.category}
              </span>
              {entry.subCategory && <span className="text-[0.75em] text-muted-2">{entry.subCategory}</span>}
            </div>
            <h1 className="font-display text-[2.6em] font-bold leading-none tracking-tight">{entry.name}</h1>
            <p className="mt-4 max-w-md text-[0.9em] leading-relaxed text-muted">{subtitle(entry)}</p>

            <div className="mt-7 flex flex-wrap gap-3">
              {isInstallable ? (
                <>
                  {installing ? null
                    : installed
                      ? (
                        <>
                          <Action label="Launch" variant="primary" onPress={onLaunchApp} />
                          <Action label="Uninstall" onPress={onUninstall} />
                        </>
                      )
                      : <Action label="Install" variant="primary" onPress={onInstall} />}
                  {onToggleFavorite && (
                    <Action label={favorited ? 'Favorited' : 'Favorite'} onPress={() => onToggleFavorite(!favorited)} />
                  )}
                  <Action label="Back" onPress={onBack} />
                </>
              ) : (
                <>
                  {added
                    ? <Action label="Remove from Steam" onPress={onRemove} />
                    : <Action label="Add to Steam" variant="primary" onPress={onAdd} disabled={!steamInstalled} />}
                  <Action label="Launch" variant={added ? 'primary' : 'secondary'} onPress={onLaunch} disabled={!steamInstalled} />
                  {onToggleFavorite && (
                    <Action label={favorited ? 'Favorited' : 'Favorite'} onPress={() => onToggleFavorite(!favorited)} />
                  )}
                  <Action label="Back" onPress={onBack} />
                </>
              )}
              <BenchmarkAffordance gameSlug={entry.id} os={platformOs}
                onStart={(t) => { setBenchTarget(t); setBenchmarking(true); }} />
            </div>

            {isInstallable && installing && (
              <div className="mt-7 max-w-sm">
                <div className="mb-2 flex justify-between text-[0.78em]">
                  <span className="text-muted">Installing…</span>
                  <span className="font-display font-semibold text-accent">{percent}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-surface-2">
                  <div className="h-full rounded-full bg-accent shadow-[0_0_12px_var(--accent-glow)] transition-[width] duration-300"
                    style={{ width: `${percent}%` }} />
                </div>
              </div>
            )}

            {note && (
              <p className="mt-6 inline-block rounded-sm2 border border-line bg-surface/60 px-4 py-2.5 text-[0.85em] text-muted">
                {note}
              </p>
            )}
          </div>
        </div>
      </div>
    </FocusProvider>
  );
}
