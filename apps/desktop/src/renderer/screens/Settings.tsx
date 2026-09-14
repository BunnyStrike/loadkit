import { GameStorage } from '../components/GameStorage';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { useFocusScroll } from '../lib/useFocusScroll';
import type { AppInfo, DisplayMode } from '@shared/types';
import { FLAGS } from '@shared/flags';
import type { FlagSpec } from '@shared/flags';
import { HEARTBEAT_FIELDS, NEVER_SENT } from '@shared/telemetry';
import { FocusProvider } from '../lib/FocusProvider';
import { betaOptInAtom } from '../lib/flags';
import { telemetryAtom } from '../lib/telemetry';
import { manualModeAtom, displayModeAtom, modalityAtom, platformAtom } from '../input/inputMode';
import { themeAtom, THEMES, motionEnabledAtom, type ThemeDef } from '../theme';
import { presentationAtom } from '../lib/presentation';
import { useInstallNow } from '../components/UpdateStatusLine';
import type { Presentation } from '@shared/types';
import { Screen } from '../components/Screen';

const OPTIONS: Array<{ label: string; value: 'auto' | DisplayMode }> = [
  { label: 'Auto', value: 'auto' }, { label: 'Desktop', value: 'desktop' },
  { label: 'Handheld', value: 'handheld' }, { label: 'TV', value: 'tv' },
];

const PRESENTATION_OPTIONS: Array<{ label: string; value: Presentation }> = [
  { label: 'Auto', value: 'auto' }, { label: 'Desktop window', value: 'desktop' },
  { label: 'Big Picture', value: 'big-picture' },
];

function ModeButton({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 px-4 py-2 font-display text-[0.8em] font-medium uppercase tracking-wide transition-colors
        ${active ? 'bg-accent text-accent-ink' : 'border border-line bg-surface text-muted hover:text-fg'} ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Back
    </button>
  );
}

/** Generic secondary button — same shape as BackButton, but with a caller-supplied label so it
 *  can be reused for other one-shot actions (e.g. Reset install id) without another near-copy. */
function ActionButton({ label, onPress }: { label: string; onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

function ThemeSwatch({ theme, active, onPress }: { theme: ThemeDef; active: boolean; onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress} aria-label={theme.name}
      // w-[8.8em], not w-[132px]: the box's own padding/height (p-2.5, h-9) are rem-based, so a
      // fixed px width stopped following --font-base once `zoom` was removed. 8.8em resolves off
      // the button's inherited font-size — #root's --font-base, since nothing between here and
      // #root sets its own font-size — so it reproduces 132px exactly at the base 15px and then
      // tracks --font-base (and therefore --ui-scale) the same way the children now do.
      className={`focus-ring relative flex w-[8.8em] flex-col gap-2.5 rounded-sm2 border p-2.5 text-left transition-colors
        ${active ? 'border-accent' : 'border-line hover:border-line-strong'} ${focused ? 'is-focused' : ''}`}
      style={{ background: theme.swatch.bg }}>
      <div className="flex gap-1.5">
        <span className="h-9 flex-1 rounded-tile" style={{ background: theme.swatch.surface }} />
        <span className="h-9 w-3.5 rounded-tile" style={{ background: theme.swatch.accent, boxShadow: `0 0 10px ${theme.swatch.accent}66` }} />
      </div>
      <div className="flex items-center justify-between gap-1">
        <span className="truncate font-display text-[0.76em] font-medium text-white/90">{theme.name}</span>
        {theme.premium && (
          <span className="shrink-0 rounded-tile bg-white/12 px-1.5 py-0.5 text-[0.58em] font-semibold uppercase tracking-wide text-white/75">Pro</span>
        )}
      </div>
      {active && <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full ring-2 ring-black/30"
        style={{ background: theme.swatch.accent }} />}
    </button>
  );
}

function ToggleRow({ label, description, on, onPress }: {
  label: string; description?: string; on: boolean; onPress: () => void;
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress} role="switch" aria-checked={on}
      className={`focus-ring flex w-full items-center justify-between gap-4 rounded-sm2 border border-line
        bg-surface px-4 py-3 text-left transition-colors hover:border-line-strong ${focused ? 'is-focused' : ''}`}>
      <span>
        <span className="block font-display text-[0.85em] font-medium text-fg">{label}</span>
        {description && <span className="mt-0.5 block text-[0.78em] text-muted">{description}</span>}
      </span>
      <span aria-hidden className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? 'bg-accent' : 'bg-surface-2'}`}>
        <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-0'}`} />
      </span>
    </button>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium text-fg">{value}</dd>
    </>
  );
}

/** Version + update health.
 *
 *  WHY THIS EXISTS: until 2026-08-28 there was no way to see which build you were running, and a
 *  failed update check was invisible everywhere in the product. On the Steam Machine that meant a
 *  Steam shortcut had been quietly launching 0.1.0 for weeks while newer builds sat unused, and an
 *  update check that never downloaded left no evidence at all.
 *
 *  The TopBar stays silent about failures on purpose — `UpdateStatus` has no error variant because
 *  an offline device must look completely normal. Settings is the opposite case: someone came here
 *  to ask, so it answers honestly. */
function About({ onInstallStart }: { onInstallStart?: (version: string) => void }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  // An older main process has no such IPC. Say so rather than spinning forever. Decided in the
  // initialiser, not in the effect below: whether the IPC exists is a fact about the preload
  // bridge that is already settled at first render, so setting it from an effect only bought a
  // throwaway "loading" frame and a cascading re-render (react-hooks/set-state-in-effect).
  const [unavailable, setUnavailable] = useState(() => !window.loadkit?.getAppInfo);
  // "Restart to update", reachable here as well as in the header — the header line is easy to
  // miss on a TV and this is where someone comes to ask about updates.
  const install = useInstallNow();

  useEffect(() => {
    let live = true;
    const api = window.loadkit?.getAppInfo;
    if (!api) return;
    api()
      .then((v) => { if (live) setInfo(v); })
      .catch(() => { if (live) setUnavailable(true); });
    return () => { live = false; };
  }, []);

  const updateLine = (): string => {
    if (!info) return '—';
    switch (info.updateStatus.kind) {
      case 'downloading': return `Downloading ${info.updateStatus.version}…`;
      case 'ready': return install.state === 'idle'
        ? `${info.updateStatus.version} ready — restart to apply`
        : install.text(info.updateStatus.version);
      case 'just-updated': return `Updated to ${info.updateStatus.version}`;
      case 'available-manual': return `${info.updateStatus.version} available to download`;
      default: break;
    }
    // Nothing to install: fall back to what the CHECK did, which is the part that was invisible.
    switch (info.lastCheck.state) {
      case 'ok': return 'Up to date';
      case 'checking': return 'Checking…';
      case 'failed': return `Check failed${info.lastCheck.detail ? ` — ${info.lastCheck.detail}` : ''}`;
      default: return 'Not checked yet';
    }
  };

  return (
    <section className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
      <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">About</h2>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[0.9em]">
        <Row label="Version" value={unavailable ? 'unavailable' : (info?.version ?? '—')} />
        <Row label="Updates" value={unavailable ? 'unavailable' : updateLine()} />
      </dl>
      {info?.updateStatus.kind === 'ready' && install.state !== 'installing' ? (
        <div className="mt-4">
          <ActionButton label="Restart to update" onPress={() => {
            if (info.updateStatus.kind === 'ready') onInstallStart?.(info.updateStatus.version);
            install.press();
          }} />
        </div>
      ) : null}
      {info?.lastCheck.state === 'failed' ? (
        <p className="mt-3 text-[0.8em] text-muted">
          Loadkit could not reach the update server. It will try again next time you open the app —
          your games and fixes are unaffected.
        </p>
      ) : null}
    </section>
  );
}

export function Settings({ onBack, onInstallStart }: { onBack?: () => void; onInstallStart?: (version: string) => void } = {}) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'settings-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);
  const [manual, setManual] = useAtom(manualModeAtom);
  const [presentation, setPresentationAtom] = useAtom(presentationAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const [motionEnabled, setMotionEnabled] = useAtom(motionEnabledAtom);
  const mode = useAtomValue(displayModeAtom);
  const modality = useAtomValue(modalityAtom);
  const platform = useAtomValue(platformAtom);

  // The SAVED opt-in, seeded at boot from loadkit:flags:get. Read from the atom rather than
  // held locally so the switch shows what is on disk even on the first render after a restart -
  // a local useState(false) rendered "off" for a user who had opted in.
  const [beta, setBeta] = useAtom(betaOptInAtom);
  const [betaError, setBetaError] = useState<string | null>(null);
  // The opt-in this SESSION resolved its flags with. Flags resolve once at startup, so a restart
  // is needed exactly while the saved value differs from it - toggling back to it means there is
  // nothing left to apply and the notice must go away.
  const [sessionBeta] = useState(beta);
  const restartNeeded = beta !== sessionBeta;

  // Optimism is wrong here: the switch only moves once main confirms the write. A switch that
  // flips before the save succeeds is how a user ends up reporting a state that never existed.
  const onToggleBeta = async () => {
    const next = !beta;
    const res = await window.loadkit.flags.setBeta(next);
    if (res.ok) {
      setBeta(next);
      setBetaError(null);
    } else {
      setBetaError(res.error);
    }
  };

  const betaFeatures = FLAGS.filter((f: FlagSpec) => f.stage === 'beta');

  // The SAVED telemetry state, seeded at boot from loadkit:telemetry:get (or the fail-closed
  // default if that never resolved). Same discipline as beta above: optimism is wrong here too,
  // so the switch only moves once main confirms the write.
  const [telemetry, setTelemetry] = useAtom(telemetryAtom);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);
  const [resetNote, setResetNote] = useState<string | null>(null);

  const onToggleTelemetry = async () => {
    const next = !telemetry.enabled;
    const res = await window.loadkit.telemetry.setEnabled(next);
    if (res.ok) {
      setTelemetry({ ...telemetry, enabled: next });
      setTelemetryError(null);
    } else {
      setTelemetryError(res.error);
    }
  };

  const onResetInstallId = async () => {
    const res = await window.loadkit.telemetry.resetInstallId();
    if (res.ok) {
      const fresh = await window.loadkit.telemetry.get();
      setTelemetry(fresh);
      setResetNote('New id from now on.');
    } else {
      setTelemetryError(res.error);
    }
  };

  // Optimistic like the density buttons above (manualModeAtom) — the window's fullscreen state
  // has no error-prone side effect worth blocking the click on. Unlike beta, a failed save just
  // leaves the window wherever it already was, so the failure is swallowed rather than surfaced.
  const onSetPresentation = (v: Presentation) => {
    setPresentationAtom(v);
    window.loadkit.setPresentation(v).catch(() => {});
  };

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="mx-auto w-full max-w-[90em] px-shell pb-8">
        <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Settings</h1>
        <p className="mb-8 mt-2 text-[0.85em] text-muted">Tune how Loadkit looks and behaves on this device.</p>

        <div className="grid items-start gap-6" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 28em), 1fr))' }}>
        <div role="group" aria-label="Appearance and controls">
        <h2 className="mb-4 font-display text-[1.2em] font-semibold">Appearance and controls</h2>

        <section className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Theme</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">Choose the colors used throughout Loadkit.</p>
          <div className="flex flex-wrap gap-3">
            {THEMES.map((t) => (
              <ThemeSwatch key={t.id} theme={t} active={theme === t.id} onPress={() => setTheme(t.id)} />
            ))}
          </div>
        </section>

        <section className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Display mode</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
            Choose text and control sizes. <span className="text-fg">Auto</span> adapts to your device.
          </p>
          <div className="flex flex-wrap gap-2.5">
            {OPTIONS.map((o) => (
              <ModeButton key={o.value} label={o.label} active={manual === o.value} onPress={() => setManual(o.value)} />
            ))}
          </div>
          <p className="mt-4 text-[0.8em] text-muted-2">
            Currently showing:{' '}
            <span data-testid="detected-mode" className="font-display font-semibold text-accent">{mode}</span>
          </p>
        </section>

        <section className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Presentation</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
            Windowed on desktop, full-screen in Game Mode. Big Picture forces full-screen.
          </p>
          <div className="flex flex-wrap gap-2.5">
            {PRESENTATION_OPTIONS.map((o) => (
              <ModeButton key={o.value} label={o.label} active={presentation === o.value} onPress={() => onSetPresentation(o.value)} />
            ))}
          </div>
        </section>

        <section className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Motion</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
            Play animated game artwork. Turn it off to save battery. Reduced-motion and low-battery settings are always respected.
          </p>
          <ToggleRow label="Animated artwork" on={motionEnabled} onPress={() => setMotionEnabled((v) => !v)} />
        </section>

        </div>
        <div role="group" aria-label="Storage and app">
        <h2 className="mb-4 font-display text-[1.2em] font-semibold">Storage and app</h2>
        <GameStorage />
        <About onInstallStart={onInstallStart} />
        <section className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Beta features</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
            Try features before they&rsquo;re finished. They may be rough, and they can change or disappear.
          </p>
          <ToggleRow label="Beta features" description="Opt in to unfinished features on this device."
            on={beta} onPress={() => { void onToggleBeta(); }} />
          {restartNeeded && (
            <p className="mt-3 text-[0.8em] text-accent">Restart Loadkit to apply.</p>
          )}
          {betaError && (
            <p className="mt-3 text-[0.8em] text-fg">Could not save: {betaError}</p>
          )}
          {betaFeatures.length > 0 ? (
            <ul className="mt-4 space-y-2">
              {betaFeatures.map((f) => (
                <li key={f.name} className="text-[0.8em] text-muted">{f.summary}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-[0.8em] text-muted-2">Nothing is in beta right now.</p>
          )}
        </section>

        <section className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Usage report</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">One small anonymous report a day so installs can be counted. It sends {HEARTBEAT_FIELDS.join(', ')}. It never sends {NEVER_SENT.join(', ')}.</p>
          <ToggleRow label="Send usage report" on={telemetry.enabled} onPress={() => void onToggleTelemetry()} />
          {telemetryError && <p className="mt-2 text-[0.8em] text-danger">{telemetryError}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-4">
            <ActionButton label="Reset install id" onPress={() => void onResetInstallId()} />
            {resetNote && <span className="text-[0.8em] text-muted">{resetNote}</span>}
          </div>
        </section>

        <section className="mb-6 rounded-tile border border-line bg-surface/80 p-5">
          <h2 className="mb-4 font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">System</h2>
          <dl className="grid grid-cols-[9rem_auto] gap-y-3 text-[0.88em]">
            <Row label="OS" value={platform.os} />
            <Row label="Steam Deck" value={String(platform.isSteamDeck)} />
            <Row label="Game Mode" value={String(platform.isGameMode)} />
            <Row label="Input" value={modality} />
            <Row label="Resolved mode" value={mode} />
          </dl>
          {/* The one way out in Game Mode that is not Steam's overlay: no chrome, no native menu,
              no keyboard there, and the operator could not find a way to quit (2026-09-07). Goes
              through main's app.quit() so a pending update still applies on the way out. */}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <ActionButton label="Quit Loadkit" onPress={() => { void window.loadkit?.quit?.(); }} />
            {platform.isGameMode ? (
              <span className="text-[0.78em] text-muted">Or press the Steam button and choose Exit Game.</span>
            ) : null}
          </div>
        </section>

        </div>
        </div>
        {onBack && <div className="mt-2"><BackButton onPress={onBack} /></div>}
      </Screen>
    </FocusProvider>
  );
}
