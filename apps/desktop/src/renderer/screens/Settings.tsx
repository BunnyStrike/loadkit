import { GameStorage } from '../components/GameStorage';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { useFocusScroll } from '../lib/useFocusScroll';
import { FocusButton } from '../components/FocusButton';
import type { AppInfo, DeveloperStatus, DisplayMode } from '@shared/types';
import type { ModsCatalogStatus } from '@shared/mods';
import { FLAGS } from '@shared/flags';
import type { FlagSpec } from '@shared/flags';
import { HEARTBEAT_FIELDS, NEVER_SENT, OUTCOME_FIELDS } from '@shared/telemetry';
import { FocusProvider } from '../lib/FocusProvider';
import { betaOptInAtom } from '../lib/flags';
import { telemetryAtom } from '../lib/telemetry';
import { manualModeAtom, displayModeAtom, modalityAtom, platformAtom } from '../input/inputMode';
import { motionEnabledAtom } from '../theme';
import { presentationAtom } from '../lib/presentation';
import { useInstallNow } from '../components/UpdateStatusLine';
import { StatusChip } from '@novalite/rig-ui';
import { SettingsSectionNav, SETTINGS_PANE_KEY, settingsNavItemKey } from '../components/SettingsSectionNav';
import type { SettingsSectionId } from '../components/SettingsSectionNav';
import { DiagnosticsSheet } from '../components/DiagnosticsSheet';
import { deviceSentences, layoutReason } from '../lib/deviceSentences';
import type { Presentation } from '@shared/types';
import { Screen } from '../components/Screen';
import { DeveloperSection } from '../components/settings/DeveloperSection';

const OPTIONS: Array<{ label: string; value: 'auto' | DisplayMode }> = [
  { label: 'Auto', value: 'auto' }, { label: 'Desktop', value: 'desktop' },
  { label: 'Handheld', value: 'handheld' }, { label: 'TV', value: 'tv' },
];

const PRESENTATION_OPTIONS: Array<{ label: string; value: Presentation }> = [
  { label: 'Auto', value: 'auto' }, { label: 'Window', value: 'desktop' },
  { label: 'Full screen', value: 'big-picture' },
];

const MOTION_OPTIONS: Array<{ label: string; value: boolean }> = [
  { label: 'On', value: true }, { label: 'Off', value: false },
];

const SELECTED = 'data-[selected=true]:!border-accent data-[selected=true]:text-accent';

/** One setting: the name and a plain-language line on the left, its segmented choice on the right. */
function Segmented<T extends string | boolean>({ label, description, options, value, onChange, keyPrefix, children }: {
  label: string; description: ReactNode; options: Array<{ label: string; value: T }>; value: T;
  onChange: (v: T) => void; keyPrefix: string; children?: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line px-5 py-4 last:border-b-0">
      <div className="min-w-0 flex-1 basis-[14em]">
        <div className="font-display text-[0.95em] font-semibold text-fg">{label}</div>
        <p className="mt-0.5 text-[0.82em] text-muted">{description}</p>
        {children}
      </div>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <FocusButton key={String(o.value)} focusKey={`${keyPrefix}-${String(o.value)}`} scrollOnFocus
            selected={value === o.value} pressed={value === o.value} className={SELECTED}
            onPress={() => onChange(o.value)}>{o.label}</FocusButton>
        ))}
      </div>
    </div>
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

function ToggleRow({ label, description, on, onPress, focusKey, testId }: {
  label: string; description?: string; on: boolean; onPress: () => void; focusKey?: string; testId?: string;
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onPress, onFocus: centerOnFocus, ...(focusKey ? { focusKey } : {}) });
  return (
    <button ref={ref} onClick={onPress} role="switch" aria-checked={on} data-testid={testId}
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
type Install = ReturnType<typeof useInstallNow>;

/** App version + update health, loaded once by Settings so About and "This device" agree. */
function useAppInfo() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  // An older main process has no such IPC. Say so rather than spinning forever. Decided in the
  // initialiser, not in the effect below: whether the IPC exists is a fact about the preload
  // bridge that is already settled at first render (react-hooks/set-state-in-effect).
  const [unavailable, setUnavailable] = useState(() => !window.loadkit?.getAppInfo);
  useEffect(() => {
    let live = true;
    const api = window.loadkit?.getAppInfo;
    if (!api) return;
    api()
      .then((v) => { if (live) setInfo(v); })
      .catch(() => { if (live) setUnavailable(true); });
    return () => { live = false; };
  }, []);
  return { info, unavailable };
}

function About({ info, unavailable, install, onInstallStart }: {
  info: AppInfo | null; unavailable: boolean; install: Install; onInstallStart?: (version: string) => void;
}) {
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
    <section aria-label="Updates" className="rounded-tile border border-line bg-surface/80 p-5">
      <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">About</h2>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[0.9em]">
        <Row label="Version" value={unavailable ? 'unavailable' : (info?.version ?? '—')} />
        <Row label="Updates" value={unavailable ? 'unavailable' : updateLine()} />
      </dl>
      {info?.updateStatus.kind === 'ready' && install.state !== 'installing' ? (
        <div className="mt-4">
          <FocusButton scrollOnFocus onPress={() => {
            if (info.updateStatus.kind === 'ready') onInstallStart?.(info.updateStatus.version);
            install.press();
          }}>Restart to update</FocusButton>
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

/** Shown only while the mods catalog on this device is failing closed: its saved data can't be read, so no
 *  catalog mods are listed. Resetting clears that data and fetches the catalog again; installed mods stay. */
function ModsCatalogRow() {
  const [status, setStatus] = useState<ModsCatalogStatus | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let live = true;
    const api = window.loadkit?.mods?.catalogStatus;
    if (!api) return;
    api().then((v) => { if (live) setStatus(v); }).catch(() => { /* Unknown is not failing: stay hidden. */ });
    return () => { live = false; };
  }, []);
  if (!status?.failing) return null;
  const ask = () => { setConfirming(true); setTimeout(() => setFocus(MODS_CATALOG_CANCEL_KEY), 0); };
  const cancel = () => { setConfirming(false); setTimeout(() => setFocus(MODS_CATALOG_RESET_KEY), 0); };
  const reset = async () => {
    setWorking(true);
    setError(null);
    try {
      await window.loadkit.mods.resetCatalog();
      const next = await window.loadkit.mods.catalogStatus();
      setStatus(next);
      setConfirming(false);
      // The row goes away once it works again, taking the focused button with it: hand focus to the nav.
      if (!next.failing) setFocus(settingsNavItemKey('updates'));
      else setTimeout(() => setFocus(MODS_CATALOG_RESET_KEY), 0);
    } catch {
      setError('The mods catalog could not be reset. Try again.');
      setTimeout(() => setFocus(MODS_CATALOG_CANCEL_KEY), 0);
    } finally {
      setWorking(false);
    }
  };
  return (
    <section aria-label="Mods catalog" className="mt-4 rounded-tile border border-line bg-surface/80 p-5">
      <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Mods catalog</h2>
      <p role="status" className="mt-2 text-[0.85em] text-muted">{status.reason}</p>
      {error && <p className="mt-2 text-[0.8em] text-danger">{error}</p>}
      {status.resettable === false ? null : confirming ? (
        <div className="mt-4">
          <p className="text-[0.85em] text-fg">
            Reset the mods catalog? Loadkit clears its saved copy and fetches it again. Mods you have installed stay as they are.
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            <FocusButton focusKey={MODS_CATALOG_CANCEL_KEY} scrollOnFocus onPress={cancel}>Cancel</FocusButton>
            <FocusButton focusKey={MODS_CATALOG_CONFIRM_KEY} scrollOnFocus variant="danger" ariaDisabled={working}
              onPress={() => { if (!working) void reset(); }}>Reset</FocusButton>
          </div>
        </div>
      ) : (
        <div className="mt-4">
          <FocusButton focusKey={MODS_CATALOG_RESET_KEY} scrollOnFocus variant="danger" onPress={ask}>Reset mods catalog</FocusButton>
        </div>
      )}
    </section>
  );
}
const MODS_CATALOG_RESET_KEY = 'settings-mods-catalog-reset';
const MODS_CATALOG_CANCEL_KEY = 'settings-mods-catalog-cancel';
const MODS_CATALOG_CONFIRM_KEY = 'settings-mods-catalog-confirm';

export function Settings({ onBack, onInstallStart, initialSection }: { onBack?: () => void; onInstallStart?: (version: string) => void; initialSection?: SettingsSectionId } = {}) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'settings-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);
  const [manual, setManual] = useAtom(manualModeAtom);
  const [presentation, setPresentationAtom] = useAtom(presentationAtom);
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

  const { info, unavailable } = useAppInfo();
  const install = useInstallNow();
  const [section, setSection] = useState<SettingsSectionId>(initialSection ?? 'display');

  // Copy diagnostics: read the snapshot from main, put it on the clipboard, and when that is not
  // possible (no clipboard API, or it rejects) show the text in a sheet instead - Game Mode has
  // no keyboard to select it with.
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const [sheetText, setSheetText] = useState<string | null>(null);
  const onCopyDiagnostics = async () => {
    setCopyState('copying');
    let text: string;
    try {
      text = await window.loadkit.readDiagnostics();
    } catch {
      setCopyState('failed');
      return;
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
    } catch {
      setCopyState('idle');
      setSheetText(text);
    }
  };
  const closeSheet = () => { setSheetText(null); setFocus(COPY_FOCUS_KEY); };

  // Developer mode: Linux only. The status arrives by push (current value delivered on subscribe).
  const developerApi = platform.os === 'linux' ? window.loadkit?.developer : undefined;
  const [developer, setDeveloper] = useState<DeveloperStatus | null>(null);
  const sectionRef = useRef(section);
  useEffect(() => { sectionRef.current = section; }, [section]);
  useEffect(() => {
    if (!developerApi) return;
    return developerApi.onChanged((s) => {
      setDeveloper(s);
      // Developer settings went away (hidden, or no longer available) while open: land on a section that exists.
      if ((!s.available || !(s.unlocked || s.access.on || s.devtools.live)) && sectionRef.current === 'developer') {
        setSection('display');
        setFocus(settingsNavItemKey('display'));
      }
    });
  }, [developerApi]);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  // Also shown while hidden if access or DevTools is somehow live (e.g. a stuck unit), so it can be turned off.
  const developerShown = !!developerApi && !!developer?.available && (developer.unlocked || developer.access.on || developer.devtools.live);
  // Settings → This device → Developer mode. Turning it on asks first; turning it off is one press.
  const [devConfirm, setDevConfirm] = useState(false);
  const askDeveloperMode = () => { setDevConfirm(true); setTimeout(() => setFocus(DEV_MODE_CANCEL_KEY), 0); };
  const cancelDeveloperMode = () => { setDevConfirm(false); setTimeout(() => setFocus(DEV_MODE_TOGGLE_KEY), 0); };
  const turnOnDeveloperMode = () => {
    if (!developerApi) return;
    setDevConfirm(false);
    void developerApi.unlock().then(() => developerApi.getStatus()).then((s) => {
      setDeveloper(s);
      if (s.unlocked) { setToast('Developer mode on'); setSection('developer'); }
    }).catch(() => setToast("Couldn't turn on developer mode"));
  };
  const onHideDeveloper = () => {
    if (!developerApi) return;
    // From the Developer section the button unmounts with it, so hand focus to a nav entry that stays.
    if (sectionRef.current === 'developer') {
      setSection('display');
      setFocus(settingsNavItemKey('display'));
    }
    void developerApi.hide().then(() => developerApi.getStatus()).then((s) => {
      setDeveloper(s);
      if (!s.unlocked) setToast('Developer mode off');
    }).catch(() => {});
  };

  const sentences = deviceSentences(platform, { modality, mode, app: info ?? { version: '', updateStatus: { kind: 'idle' }, lastCheck: { state: 'never' } } });
  // Without app info there is no honest update sentence; drop it rather than guess.
  const deviceLines = info ? sentences : sentences.slice(0, -1);
  const layoutLine = manual === 'auto'
    ? layoutReason(platform, platform.screen)
    : `You chose ${OPTIONS.find((o) => o.value === manual)?.label ?? manual}.`;

  const startInstall = () => {
    if (info?.updateStatus.kind === 'ready') onInstallStart?.(info.updateStatus.version);
    install.press();
  };

  const panel = 'rounded-tile border border-line bg-surface/80';
  const sectionTitle = (id: SettingsSectionId) => ({
    display: 'Display & controls', storage: 'Storage', updates: 'Updates', privacy: 'Privacy', beta: 'Beta features', device: 'This device', developer: 'Developer',
  })[id];

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="mx-auto w-full max-w-[90em] px-shell pb-8">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-6">
          <div className="min-w-0 flex-1 basis-[14em] max-w-[20em]">
            <h1 className="mb-4 font-display text-[2.1em] font-bold leading-none tracking-tight">Settings</h1>
            <SettingsSectionNav current={section} onSelect={setSection} showDeveloper={developerShown}
              onQuit={() => { void window.loadkit?.quit?.(); }}
              quitHint={platform.isGameMode ? <span className="text-[0.78em] text-muted">Or press the Steam button and choose Exit Game.</span> : null} />
          </div>
          <PaneFocus>
            <p className="mb-3 font-display text-[0.8em] font-semibold uppercase tracking-wider text-muted">{sectionTitle(section)}</p>

            {section === 'display' && (
              <div className={panel}>
                <Segmented label="Layout" keyPrefix="settings-layout" options={OPTIONS} value={manual} onChange={setManual}
                  description={layoutLine}>
                  <p className="mt-1 text-[0.78em] text-muted-2">
                    Currently showing: <span data-testid="detected-mode" className="font-display font-semibold text-accent">{mode}</span>
                  </p>
                </Segmented>
                <Segmented label="Open as" keyPrefix="settings-open-as" options={PRESENTATION_OPTIONS} value={presentation}
                  onChange={onSetPresentation}
                  description="How Loadkit's window starts. Auto goes full screen in Game Mode." />
                <Segmented label="Animated artwork" keyPrefix="settings-motion" options={MOTION_OPTIONS} value={motionEnabled}
                  onChange={setMotionEnabled}
                  description="Moving backgrounds behind games. Off saves battery. Reduced-motion and low-battery settings are always respected." />
              </div>
            )}

            {section === 'storage' && <GameStorage />}

            {section === 'updates' && (
              <>
                <About info={info} unavailable={unavailable} install={install} onInstallStart={onInstallStart} />
                <ModsCatalogRow />
              </>
            )}

            {section === 'developer' && developerShown && developerApi && <DeveloperSection status={developer} api={developerApi} onHide={onHideDeveloper} />}

            {section === 'privacy' && (
              <section aria-label="Usage report" className={`${panel} p-5`}>
                <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Usage report</h2>
                <p className="mb-4 mt-1.5 text-[0.82em] text-muted">One small anonymous report a day so installs can be counted. It sends {HEARTBEAT_FIELDS.join(', ')}. When you apply or undo a fix it also sends the result: {OUTCOME_FIELDS.join(', ')}. It never sends {NEVER_SENT.join(', ')}.</p>
                <ToggleRow label="Send usage report" on={telemetry.enabled} onPress={() => void onToggleTelemetry()} />
                {telemetryError && <p className="mt-2 text-[0.8em] text-danger">{telemetryError}</p>}
                <div className="mt-4 flex flex-wrap items-center gap-4">
                  <FocusButton scrollOnFocus variant="danger" onPress={() => void onResetInstallId()}>Reset install id</FocusButton>
                  {resetNote && <span className="text-[0.8em] text-muted">{resetNote}</span>}
                </div>
              </section>
            )}

            {section === 'beta' && (
              <section aria-label="Beta features" className={`${panel} p-5`}>
                <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Beta features</h2>
                <p className="mb-4 mt-1.5 text-[0.82em] text-muted">
                  Get new versions of Loadkit before everyone else, and try features before they&rsquo;re finished. They may be rough,
                  and features can change or disappear. If you turn this off, you keep your version until the next stable one.
                </p>
                <ToggleRow label="Beta features" description="Opt in to early versions and unfinished features on this device."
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
                  <p className="mt-4 text-[0.8em] text-muted-2">No unfinished features to try right now.</p>
                )}
              </section>
            )}

            {section === 'device' && (
              <div className={panel}>
                {deviceLines.map((l) => (
                  <div key={l.text} className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
                    <StatusChip tone={l.tone}>{l.text}</StatusChip>
                    {info?.updateStatus.kind === 'ready' && l.text.includes(info.updateStatus.version) && install.state !== 'installing' ? (
                      <FocusButton scrollOnFocus variant="primary" onPress={startInstall}>Restart</FocusButton>
                    ) : null}
                  </div>
                ))}
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                  <span className="text-[0.85em] text-muted">Something wrong? Copy a diagnostics report for support.</span>
                  <div className="flex items-center gap-3">
                    <span role="status" className="text-[0.8em] text-muted">
                      {copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Could not read the report' : ''}
                    </span>
                    <FocusButton focusKey={COPY_FOCUS_KEY} testId="copy-diagnostics" scrollOnFocus
                      onPress={() => { void onCopyDiagnostics(); }}>Copy diagnostics</FocusButton>
                  </div>
                </div>
                {developerApi && developer?.available && (
                  <div className="border-t border-line px-5 py-3.5">
                    <ToggleRow label="Developer mode" focusKey={DEV_MODE_TOGGLE_KEY} testId="developer-mode-toggle"
                      description={developer.unlocked
                        ? 'On. The tools are in Settings → Developer, each with its own switch.'
                        : 'Tools for testing this device from another computer. Off until you turn it on.'}
                      on={developer.unlocked} onPress={developer.unlocked ? onHideDeveloper : askDeveloperMode} />
                    {devConfirm && !developer.unlocked && <DeveloperModeConfirm onConfirm={turnOnDeveloperMode} onCancel={cancelDeveloperMode} />}
                  </div>
                )}
              </div>
            )}
          </PaneFocus>
        </div>
        <div role="status" aria-live="polite" className={toast ? 'fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-sm2 border border-line-strong bg-surface px-5 py-3 text-[0.9em] text-fg shadow-lg' : 'sr-only'}>{toast}</div>
        {onBack && <div className="mt-6"><BackButton onPress={onBack} /></div>}
        {sheetText !== null && <DiagnosticsSheet text={sheetText} onClose={closeSheet} />}
      </Screen>
    </FocusProvider>
  );
}

const COPY_FOCUS_KEY = 'settings-copy-diagnostics';
export const DEV_MODE_TOGGLE_KEY = 'settings-developer-mode';
const DEV_MODE_CONFIRM_KEY = 'settings-developer-mode-confirm';
const DEV_MODE_CANCEL_KEY = 'settings-developer-mode-cancel';

/** What turning on developer mode opens up, said before it happens. */
function DeveloperModeConfirm({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="dialog" aria-label="Turn on developer mode?" data-testid="developer-mode-confirm" data-agent-off-limits className="mt-3 rounded-sm2 border border-warn/60 bg-warn/5 p-4 text-[0.85em]">
      <p className="font-display font-semibold text-fg">Turn on developer mode?</p>
      <p className="mt-1.5 text-muted">It adds a Developer section to Settings with tools for testing this device from another computer: logs, a device check, keep awake, remote shell setup, pushed test builds and agent control.</p>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-muted">
        <li>Nothing starts by itself. Each tool has its own switch, and every switch starts off.</li>
        <li>Nothing listens on your network unless you turn on LAN SSH, and that only takes a key you confirm on this screen.</li>
        <li>The shell, pushed builds and agent control are reached over SSH (Tailscale or a paired key). Agent control also needs a token.</li>
        <li>A &ldquo;Developer mode on&rdquo; badge shows at the top while it&rsquo;s on. One press turns it all off.</li>
      </ul>
      <div className="mt-3 flex flex-wrap gap-3">
        <FocusButton focusKey={DEV_MODE_CONFIRM_KEY} testId="developer-mode-confirm-on" scrollOnFocus variant="primary" onPress={onConfirm}>Turn on</FocusButton>
        <FocusButton focusKey={DEV_MODE_CANCEL_KEY} scrollOnFocus variant="ghost" onPress={onCancel}>Cancel</FocusButton>
      </div>
    </div>
  );
}

/** The content pane as one Norigin group, so the nav can hand focus to "whatever is first". */
function PaneFocus({ children }: { children: ReactNode }) {
  const { ref, focusKey } = useFocusable({ focusKey: SETTINGS_PANE_KEY, trackChildren: true, saveLastFocusedChild: true });
  return (
    <FocusProvider value={focusKey}>
      <main ref={ref} data-settings-pane className="min-w-0 flex-[999_1_32em]">{children}</main>
    </FocusProvider>
  );
}
