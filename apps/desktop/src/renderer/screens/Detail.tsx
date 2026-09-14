import { useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import type { BenchmarkTarget } from '@shared/bench-types';
import { platformLabel, resolveSource } from '@shared/sources';
import { FocusProvider } from '../lib/FocusProvider';
import { CoverArt } from '../components/CoverArt';
import { platformAtom } from '../input/inputMode';
// Benchmark affordance (Task 7) — see BenchmarkAffordance's own doc comment for why "no target,
// or macOS" renders as ABSENT rather than a disabled button, and why its data-fetching lives
// entirely inside that component rather than here.
import { BenchmarkAffordance, Benchmark } from './Benchmark';
import { MotionArt } from '../components/MotionArt';
import { Screen } from '../components/Screen';

/**
 * Where the transparent logo sits over the hero. This cannot be derived from the image: Steam
 * caches a trimmed logo whose height varies per title (measured 640×360, 640×191, 640×74 for
 * different games, not a fixed canvas), so the same bottom-left CSS offset means something
 * different for each one unless the source tells us the intended anchor. Unrecognized/absent
 * values default to BottomLeft — the common case for Steam-style logo lockups.
 */
function logoAnchorClasses(anchor?: string): string {
  switch (anchor) {
    case 'UpperLeft': return 'items-start justify-start';
    case 'CenterCenter': return 'items-center justify-center';
    case 'UpperCenter': return 'items-start justify-center';
    case 'BottomCenter': return 'items-end justify-center';
    case 'BottomLeft':
    default: return 'items-end justify-start';
  }
}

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

// How each runner is described to a player. An appimage deliberately shows no installSource:
// it is a long download URL, not an id worth reading. A runnerType this build doesn't know
// (the backend can start emitting one — see StepEntry.kind's comment) falls back to the raw
// value rather than being described as something it isn't.
const RUNNER_LABEL: Record<string, string> = {
  flatpak: 'Flatpak',
  appimage: 'AppImage',
  winget: 'Windows Package Manager',
  brew: 'Homebrew cask',
};

/** What this tile IS on the machine the player is actually holding.
 *
 *  This used to look up `sources[].platform === 'linux'` unconditionally and, finding nothing
 *  on a Windows or macOS tile, describe it as "Streaming shortcut · opens in your browser" —
 *  a fabricated claim about the app, derived from a data state. "No source for this platform"
 *  is its own state (spec §5's first row): a tile with a `url` genuinely IS a web shortcut,
 *  and a tile without one is simply not available here yet. */
function subtitle(entry: AppEntry, platform: NodeJS.Platform): string {
  const source = resolveSource(entry, platform);
  if (source) {
    const label = RUNNER_LABEL[source.runnerType] ?? source.runnerType;
    return source.runnerType === 'appimage' || !source.installSource
      ? label
      : `${label} · ${source.installSource}`;
  }
  if (entry.url) return 'Streaming shortcut · opens in your browser, add it to Steam to launch from Game Mode';
  return `Not available on ${platformLabel(platform)} yet.`;
}

/** `what` matters: the same NotImplementedError means two different things.
 *  - 'steam' — writing a Steam shortcut really is Linux/SteamOS-only (steamLaunchSpec throws
 *    on any other platform), so naming Linux there is true.
 *  - 'app' — install/launch dispatch throws NotImplementedError for a runnerType the REGISTRY
 *    doesn't know, on any platform. Telling that player "Linux only" would be false; it means
 *    their client is older than the catalog row. */
function friendlyErrorNote(err: unknown, what: 'steam' | 'app'): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/not implemented/i.test(message) || /linux only/i.test(message)) {
    return what === 'steam'
      ? 'Adding to Steam is Linux/Steam Deck only for now.'
      : 'This app needs a newer version of Loadkit to install.';
  }
  return 'Something went wrong. Please try again.';
}

export function Detail({ entry, platform, onBack, favorited, onToggleFavorite }: {
  entry: AppEntry;
  /** The machine this is actually running on (`process.platform`, carried on PlatformInfo and
   *  passed down from App). Required, not defaulted: a default would be a guess about the
   *  player's OS, and guessing 'linux' is exactly the bug this replaced. */
  platform: NodeJS.Platform;
  onBack: () => void; favorited?: boolean; onToggleFavorite?: (on: boolean) => void;
}) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'detail-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  const [added, setAdded] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [chrome, setChrome] = useState<'present' | 'missing' | 'n/a'>('n/a');
  const [steamInstalled, setSteamInstalled] = useState(true);
  const [installed, setInstalled] = useState(false);
  const [percent, setPercent] = useState<number | null>(null);
  const installing = percent !== null;
  // Three states, not two (spec §5): installable here · a web tile · served by neither. The
  // third used to be rendered as the second, which claimed every Windows/macOS-only tile was a
  // browser shortcut and then threw "Linux/Steam Deck only" when its Add to Steam was pressed.
  const source = resolveSource(entry, platform);
  const isInstallable = !!source;
  const isWebTile = !isInstallable && !!entry.url;
  const notAvailableHere = !isInstallable && !isWebTile;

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
      setNote(friendlyErrorNote(err, 'steam'));
    }
  }

  async function onRemove() {
    if (!window.loadkit) return;
    try {
      await window.loadkit.removeFromSteam(entry);
      setAdded(false);
      setNote('Removed from Steam.');
    } catch (err) {
      setNote(friendlyErrorNote(err, 'steam'));
    }
  }

  async function onLaunch() {
    if (!window.loadkit) return;
    try {
      await window.loadkit.launchExternal(entry);
      window.loadkit.recordLaunch(entry.id).catch(() => {});
    } catch (err) {
      setNote(friendlyErrorNote(err, 'steam'));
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
      setNote(friendlyErrorNote(err, 'app'));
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
      setNote(friendlyErrorNote(err, 'app'));
    }
  }

  async function onLaunchApp() {
    if (!window.loadkit) return;
    try {
      await window.loadkit.launchApp(entry);
      window.loadkit.recordLaunch(entry.id).catch(() => {});
    } catch (err) {
      setNote(friendlyErrorNote(err, 'app'));
    }
  }

  // Hero degradation is honest: without a real hero-wide still, no banner region renders at
  // all — an all-gradient CoverArt fallback here would read as an empty, content-less band, not
  // a "poster with no art yet". The cover-2:3-driven backdrop below is unconditional (it always
  // has a fallback that reads as intentional) so the screen never regresses below what it
  // rendered before this task.
  const heroUrl = entry.art['hero-wide']?.url;
  const logoUrl = entry.art['logo-transparent']?.url;
  const logoAnchor = entry.art['logo-transparent']?.anchor;

  // Screen-swap, not a route change (App.tsx owns no benchmark route — see Benchmark.tsx's own
  // doc comment) — placed after every hook above has run unconditionally on every render, so
  // this conditional early return can never change the number/order of hooks this component
  // calls between renders.
  if (benchmarking && benchTarget) {
    return <Benchmark target={benchTarget} gameName={entry.name} onBack={() => setBenchmarking(false)} />;
  }

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="relative pt-0">
        {/* cinematic backdrop derived from the cover */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
          <CoverArt name={entry.name} art={entry.art} kind="cover-2:3"
            className="absolute -inset-[12%] scale-110 opacity-25 blur-3xl" />
          <div className="absolute inset-0 bg-gradient-to-t from-bg via-[rgba(11,13,17,0.86)] to-[rgba(11,13,17,0.55)]" />
        </div>

        {heroUrl && (
          <div data-testid="detail-hero" className="screen-in relative z-10 mx-shell mt-7 overflow-hidden rounded-tile border border-line-strong"
            style={{ aspectRatio: '21 / 9' }}>
            <MotionArt name={entry.name} art={entry.art} kind="hero-wide" active className="absolute inset-0 h-full w-full" />
            <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[rgba(11,13,17,0.85)] via-transparent to-transparent" />
            {logoUrl && (
              <div className={`pointer-events-none absolute inset-0 flex p-6 ${logoAnchorClasses(logoAnchor)}`}>
                <img src={logoUrl} alt="" data-testid="detail-hero-logo"
                  className="max-h-[38%] max-w-[48%] object-contain drop-shadow-[0_6px_22px_rgba(0,0,0,0.6)]" />
              </div>
            )}
          </div>
        )}

        <div className={`screen-in relative z-10 flex gap-10 px-shell pt-7 ${heroUrl ? 'mt-5' : ''}`}>
          <div className="shrink-0">
            <CoverArt name={entry.name} art={entry.art} kind="cover-2:3"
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
            <p className="mt-4 max-w-md text-[0.9em] leading-relaxed text-muted" data-testid="detail-subtitle">
              {subtitle(entry, platform)}
            </p>

            <div className="mt-7 flex flex-wrap gap-3">
              {notAvailableHere ? (
                // No install source for this machine and no url to open: there is nothing to
                // offer, so nothing is offered. Favorite still works — wanting it on a platform
                // it doesn't serve yet is a legitimate thing to record.
                <>
                  {onToggleFavorite && (
                    <Action label={favorited ? 'Favorited' : 'Favorite'} onPress={() => onToggleFavorite(!favorited)} />
                  )}
                  <Action label="Back" onPress={onBack} />
                </>
              ) : isInstallable ? (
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
      </Screen>
    </FocusProvider>
  );
}
