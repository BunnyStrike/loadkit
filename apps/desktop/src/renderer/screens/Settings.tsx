import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { DisplayMode } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { manualModeAtom, displayModeAtom, modalityAtom, platformAtom } from '../input/inputMode';
import { themeAtom, THEMES, motionEnabledAtom, type ThemeDef } from '../theme';

const OPTIONS: Array<{ label: string; value: 'auto' | DisplayMode }> = [
  { label: 'Auto', value: 'auto' }, { label: 'Desktop', value: 'desktop' },
  { label: 'Handheld', value: 'handheld' }, { label: 'TV', value: 'tv' },
];

function ModeButton({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 px-4 py-2 font-display text-[0.8em] font-medium uppercase tracking-wide transition-colors
        ${active ? 'bg-accent text-accent-ink' : 'border border-line bg-surface text-muted hover:text-fg'} ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Back
    </button>
  );
}

function ThemeSwatch({ theme, active, onPress }: { theme: ThemeDef; active: boolean; onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress} aria-label={theme.name}
      className={`focus-ring relative flex w-[132px] flex-col gap-2.5 rounded-sm2 border p-2.5 text-left transition-colors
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
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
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

export function Settings({ onBack }: { onBack?: () => void } = {}) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'settings-root', trackChildren: true, saveLastFocusedChild: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);
  const [manual, setManual] = useAtom(manualModeAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const [motionEnabled, setMotionEnabled] = useAtom(motionEnabledAtom);
  const mode = useAtomValue(displayModeAtom);
  const modality = useAtomValue(modalityAtom);
  const platform = useAtomValue(platformAtom);

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell screen-in max-w-3xl px-shell pt-7">
        <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Settings</h1>
        <p className="mb-8 mt-2 text-[0.85em] text-muted">Tune how Loadkit looks and behaves on this device.</p>

        <section className="mb-5 rounded-tile border border-line bg-surface/40 p-6">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Theme</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">Skin the whole app. More themes — and premium packs — coming.</p>
          <div className="flex flex-wrap gap-3">
            {THEMES.map((t) => (
              <ThemeSwatch key={t.id} theme={t} active={theme === t.id} onPress={() => setTheme(t.id)} />
            ))}
          </div>
        </section>

        <section className="mb-5 rounded-tile border border-line bg-surface/40 p-6">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Display mode</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
            Density preset. <span className="text-fg">Auto</span> reads your device; override it to preview the couch or handheld feel.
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

        <section className="mb-5 rounded-tile border border-line bg-surface/40 p-6">
          <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Motion</h2>
          <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
            Looping video art on the focused tile and the detail screen&rsquo;s hero. Always falls back to a still —
            off saves battery, and reduced-motion / low battery are honored either way.
          </p>
          <ToggleRow label="Animated artwork" on={motionEnabled} onPress={() => setMotionEnabled((v) => !v)} />
        </section>

        <section className="mb-6 rounded-tile border border-line bg-surface/40 p-6">
          <h2 className="mb-4 font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">System</h2>
          <dl className="grid grid-cols-[9rem_auto] gap-y-3 text-[0.88em]">
            <Row label="OS" value={platform.os} />
            <Row label="Steam Deck" value={String(platform.isSteamDeck)} />
            <Row label="Game Mode" value={String(platform.isGameMode)} />
            <Row label="Input" value={modality} />
            <Row label="Resolved mode" value={mode} />
          </dl>
        </section>

        {onBack && <BackButton onPress={onBack} />}
      </div>
    </FocusProvider>
  );
}
