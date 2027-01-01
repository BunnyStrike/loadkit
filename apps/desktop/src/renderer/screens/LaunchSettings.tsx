import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusable, setFocus, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import type { LaunchProfileStore, LaunchProfileView, UserLayerInput } from '@shared/launch-profile-api';
import { COMMUNITY_FIXES, validateLayer, type LayerError, type LayerSource } from '@shared/launch-profile';
import { FocusButton } from '../components/FocusButton';
import { useFocusScroll } from '../lib/useFocusScroll';

const FK = (name: string) => `launch-settings::${name}`;

const NOTICES: Record<NonNullable<LaunchProfileView['notice']>, (v: LaunchProfileView) => string> = {
  'corrupt-reset': () => 'Your launch settings file was damaged and has been reset.',
  'runner-unavailable': (v) => {
    const current = v.runners.find(r => r.current)?.label;
    return current ? `The chosen Proton build isn't available; using ${current}.` : "The chosen Proton build isn't available.";
  },
  'runner-busy': () => "The Proton build can't change while the game is running.",
  'runner-switch-cancelled': () => 'Switching Proton builds was cancelled.',
  'runner-downgrade-blocked': () => 'A recipe asked for an older Proton build, so the current one was kept.',
  'profile-unavailable': () => "Launch settings couldn't be applied last time.",
};

const communityFixText = (hasFix: boolean | undefined, on: boolean): string => {
  if (!on) return 'Off for this game. Anything a fix already installed stays in place.';
  if (hasFix === undefined) return 'If the new Proton build has a community fix for this game, it applies when you play.';
  return hasFix ? 'Proton has a community fix for this game and applies it when you play. The first start can take longer while it downloads what the game needs.'
    : 'Proton knows this game but has no community fix for it. Any built-in settings it has for the game still apply.';
};

const sourceText = (source: LayerSource | { kind: 'default' } | undefined): string | null => {
  if (!source || source.kind === 'default') return null;
  if (source.kind === 'user') return 'Your change';
  return `From ${source.title ?? 'a recipe'}`;
};

function SourceTag({ source }: { source: LayerSource | { kind: 'default' } | undefined }) {
  const text = sourceText(source);
  return text ? <span className="text-[0.75em] text-muted-2">{text}</span> : null;
}

function Field({ focusKey, label, value, onChange, disabled }: {
  focusKey: string; label: string; value: string; onChange: (v: string) => void; disabled?: boolean;
}) {
  const centerOnFocus = useFocusScroll();
  const input = useRef<HTMLInputElement | null>(null);
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: () => input.current?.focus(), onFocus: centerOnFocus });
  return (
    <span ref={ref as React.RefObject<HTMLSpanElement>} data-focusable="true" className={`inline-block rounded-sm2 ${focused ? 'is-focused ring-1 ring-info' : ''}`}>
      <input ref={input} data-focus-key={focusKey} aria-label={label} placeholder={label} value={value} disabled={disabled} autoComplete="off" spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); input.current?.blur(); setFocus(focusKey); } }}
        className="rounded-sm2 border border-line bg-surface px-2 py-1 text-[0.85em] text-fg disabled:opacity-50" />
    </span>
  );
}

const withoutDowngradeFlag = (layer: UserLayerInput & { confirmedDowngrade?: boolean } | null): UserLayerInput | null => {
  if (!layer) return null;
  const { confirmedDowngrade: _flag, ...rest } = layer;
  return rest;
};
const isEmpty = (l: UserLayerInput): boolean =>
  l.runner === undefined && !l.addArgs?.length && !l.removeArgs?.length
  && Object.keys(l.env ?? {}).length === 0 && Object.keys(l.toggles ?? {}).length === 0;
/** Drop empty containers so a layer with nothing left is stored as "no user layer". */
const tidy = (l: UserLayerInput): UserLayerInput | null => {
  const out: UserLayerInput = { ...l };
  if (out.env && Object.keys(out.env).length === 0) delete out.env;
  if (out.toggles && Object.keys(out.toggles).length === 0) delete out.toggles;
  if (out.addArgs && out.addArgs.length === 0) delete out.addArgs;
  if (out.removeArgs && out.removeArgs.length === 0) delete out.removeArgs;
  return isEmpty(out) ? null : out;
};

type Pending = { layer: UserLayerInput | null; returnFocus: string };

/** The panel's first control, in render order: the chosen Proton build (the radio a player would
 *  change), else the first build, else the first toggle, else Advanced — which always renders. */
export function launchSettingsFirstFocusKey(view: LaunchProfileView): string {
  const chosen = view.pendingRunner ?? view.runners.find(r => r.current)?.id;
  const runner = view.runners.find(r => r.id === chosen) ?? view.runners[0];
  if (runner) return FK(`runner::${runner.id}`);
  if (view.toggles[0]) return FK(`toggle::${view.toggles[0].id}`);
  return FK('advanced');
}

/** Per-game launch settings for a Loadkit-managed GOG/Epic install. Renders nothing for any other game. */
export function LaunchSettings({ store, gameId, installDir, focusFirstControlFrom, onFocusedFirstControl }: {
  store: LaunchProfileStore; gameId: string; installDir?: string;
  /** Once the panel has loaded, move focus onto its first control — but only if focus is still on
   *  this key, so a player who moved on during a slow load is not pulled back. The view is
   *  fetched after mount, so the caller cannot target a control itself. The caller clears it from
   *  onFocusedFirstControl (called either way), so a later remount does not focus again. */
  focusFirstControlFrom?: string; onFocusedFirstControl?: () => void;
}) {
  // Names the folder this panel shows so a game with two installations never edits the wrong one.
  const where = installDir ? [installDir] as const : [] as const;
  const [view, setView] = useState<LaunchProfileView | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [envName, setEnvName] = useState('');
  const [envValue, setEnvValue] = useState('');
  const [envUnset, setEnvUnset] = useState(false);
  const [addArg, setAddArg] = useState('');
  const [removeArg, setRemoveArg] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [focusAfter, setFocusAfter] = useState<string | null>(null);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const setProblem = (key: string, text: string) => setProblems(p => ({ ...p, [key]: text }));

  useEffect(() => {
    alive.current = true;
    let live = true;
    setView(null);
    setLoadFailed(false);
    void Promise.resolve(window.loadkit?.launchProfile?.view(store, gameId, ...where))
      .then(v => { if (live && alive.current) setView(v ?? null); })
      .catch(() => { if (live && alive.current) { setView(null); setLoadFailed(true); } });
    return () => { live = false; alive.current = false; };
  }, [store, gameId, installDir]);  // eslint-disable-line react-hooks/exhaustive-deps

  // Controller focus: onto the confirmation when it opens; back to where the user was when it closes
  // or when the control they pressed has unmounted.
  const loaded = view !== null;
  useEffect(() => {
    if (view && focusFirstControlFrom) {
      if (getCurrentFocusKey() === focusFirstControlFrom) setFocus(launchSettingsFirstFocusKey(view));
      onFocusedFirstControl?.();
    }
  }, [focusFirstControlFrom, loaded]);  // eslint-disable-line react-hooks/exhaustive-deps
  const pendingOpen = pending !== null;
  useEffect(() => { if (pendingOpen) setFocus(FK('confirm')); }, [pendingOpen]);
  useEffect(() => {
    if (focusAfter) {
      setFocus(focusAfter);
      document.querySelector<HTMLElement>(`[data-focus-key="${focusAfter}"]`)?.focus?.();
      setFocusAfter(null);
    }
  }, [focusAfter, view]);

  const refetch = useCallback(async () => {
    try {
      const fresh = await window.loadkit.launchProfile.view(store, gameId, ...where);
      if (alive.current && fresh) setView(fresh);
    } catch { /* keep what is shown */ }
  }, [store, gameId, installDir]);  // eslint-disable-line react-hooks/exhaustive-deps

  /** Resolves true only when the change was saved. */
  const apply = useCallback(async (layer: UserLayerInput | null, allowDowngrade = false, returnFocus?: string): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    setMessage(null);
    try {
      let result;
      try { result = await window.loadkit.launchProfile.setUser(store, gameId, layer, allowDowngrade ? { allowDowngrade: true } : undefined, ...where); }
      catch { if (alive.current) { setMessage("Launch settings couldn't be saved."); await refetch(); if (returnFocus) setFocusAfter(returnFocus); } return false; }
      if (!alive.current) return false;
      if (result.ok) { setView(result.view); setPending(null); if (returnFocus) setFocusAfter(returnFocus); return true; }
      if (result.code === 'downgrade') { setPending({ layer, returnFocus: returnFocus ?? FK('advanced') }); return false; }
      setPending(null);
      const next: Record<string, string> = {};
      let banner: string | null = null;
      for (const e of result.errors ?? []) {
        const key = e.field.startsWith('env') ? 'env' : e.field.startsWith('addArgs') ? 'addArgs' : e.field.startsWith('removeArgs') ? 'removeArgs' : null;
        if (key) next[key] ??= e.message; else banner ??= e.message;
      }
      setProblems(p => ({ ...p, ...next }));
      setMessage(banner ?? (Object.keys(next).length ? null : result.message));
      await refetch();
      if (returnFocus) setFocusAfter(returnFocus);
      return false;
    } finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }, [store, gameId, installDir, refetch]);  // eslint-disable-line react-hooks/exhaustive-deps

  if (!view) return loadFailed ? <p role="status" className="mt-5 text-[0.82em] text-muted">Launch settings couldn&apos;t be loaded.</p> : null;
  const layer: UserLayerInput = withoutDowngradeFlag(view.userLayer) ?? {};
  const disabled = !view.editable || busy;
  const change = (mutate: (l: UserLayerInput) => void, downgrade = false, focusKey = FK('advanced')): Promise<boolean> => {
    if (busyRef.current) return Promise.resolve(false);
    const next: UserLayerInput = JSON.parse(JSON.stringify(layer));
    mutate(next);
    const tidied = tidy(next);
    if (downgrade) { setPending({ layer: tidied, returnFocus: focusKey }); return Promise.resolve(false); }
    return apply(tidied, false, focusKey);
  };
  const currentLabel = view.runners.find(r => r.current)?.label ?? 'the current build';
  // The build the player has chosen (what the next Play will run), which is the installed one until a switch is pending.
  const chosenRunner = view.pendingRunner ?? view.runners.find(r => r.current)?.id;
  const userOwns = (source: LayerSource | { kind: 'default' } | undefined) => source?.kind === 'user';

  const checkEnv = (): LayerError[] => {
    const name = envName.trim();
    if (!name) return [{ field: 'env', message: 'Enter a variable name.' }];
    return validateLayer({ source: { kind: 'user' }, env: { [name]: envUnset ? null : envValue } });
  };
  const addEnv = () => {
    const errors = checkEnv();
    if (errors.length) { setProblem('env', errors[0].message); return; }
    setProblem('env', '');
    void change(l => { l.env = { ...(l.env ?? {}), [envName.trim()]: envUnset ? null : envValue }; }, false, FK('env::name'))
      .then(ok => { if (ok) { setEnvName(''); setEnvValue(''); setEnvUnset(false); } });
  };
  const addArgTo = (key: 'addArgs' | 'removeArgs', value: string, clear: () => void) => {
    const text = value.trim();
    if (!text) return;
    const errors = validateLayer({ source: { kind: 'user' }, [key]: [text] });
    if (errors.length) { setProblem(key, errors[0].message); return; }
    setProblem(key, '');
    void change(l => { l[key] = [...(l[key] ?? []), text]; }, false, FK(`${key}::input`)).then(ok => { if (ok) clear(); });
  };

  const picker = view.runners.length > 0 || view.runnerPickerDisabled;

  return (
    <section className="mt-5" aria-label="Launch settings" data-testid="launch-settings">
      <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">Launch settings</h2>
      <p className="mt-1 text-[0.82em] text-muted">Applies the next time you play.</p>
      {/* Only when the game really is running or installing; a save in flight just disables the controls for a moment. */}
      {!view.editable ? <p role="status" className="mt-1 text-[0.82em] text-muted">Settings can&apos;t change while the game is running or installing.</p> : null}
      {view.notice ? <p role="status" className="mt-1 text-[0.82em] text-muted">{NOTICES[view.notice](view)}</p> : null}
      {message ? <p role="alert" className={`mt-1 text-[0.82em] text-danger`}>{message}</p> : null}

      {picker ? (
        <div className="mt-3">
          <h3 className="text-[0.85em] font-semibold text-fg">Proton build</h3>
          {view.runnerPickerDisabled ? <p className="mt-1 text-[0.82em] text-muted">{view.runnerPickerDisabled}</p> : null}
          <div role="radiogroup" aria-label="Proton build" className="mt-1.5 space-y-1.5">
            {view.runners.map(r => (
              <div role="none" key={r.id} className="flex flex-wrap items-center gap-2">
                <RunnerOption id={r.id} label={r.label} selected={r.id === chosenRunner}
                  disabled={disabled || !!view.runnerPickerDisabled}
                  onPick={() => {
                    if (r.id === chosenRunner) return;
                    // Back to the installed build while another is waiting: pin the installed one, which cancels the pending
                    // switch (nothing to switch, and never a downgrade prompt for undoing an upgrade that has not happened).
                    void change(l => { l.runner = r.id; }, r.current ? false : r.downgrade, FK(`runner::${r.id}`));
                  }} />
                {r.current ? <span className="text-[0.75em] text-muted-2">Installed</span> : null}
                {r.id === view.pendingRunner ? <span className="text-[0.75em] text-muted-2">Switches at next Play</span> : null}
                {r.interim ? <span className="rounded-sm2 border border-line px-1.5 py-0.5 text-[0.7em] uppercase text-muted">· interim</span> : null}
                {r.capabilities.map(c => (
                  <span key={c} className="rounded-sm2 border border-line px-1.5 py-0.5 text-[0.7em] text-muted">{c === 'fsr4-upgrade' ? 'FSR 4 upgrade' : c}</span>
                ))}
              </div>
            ))}
          </div>
          {view.effective.runner ? (
            <p className="mt-1 flex items-center gap-2 text-[0.8em] text-muted">
              <SourceTag source={view.effective.runner.source} />
              {userOwns(view.effective.runner.source) ? <FocusButton scrollOnFocus focusKey={FK('reset::runner')} ariaLabel="Reset Proton build" disabled={disabled} onPress={() => void change(l => { delete l.runner; }, false, FK(`runner::${view.runners.find(r => r.current)?.id ?? ''}`))}>Reset</FocusButton> : null}
            </p>
          ) : null}
        </div>
      ) : null}

      {pending ? (
        <div role="alertdialog" aria-label={pending.layer === null ? 'Return to the default Proton build' : 'Use an older Proton build'} className="mt-3 rounded-sm2 border border-line-strong p-3">
          <p className="text-[0.85em] text-fg">
            {pending.layer === null
              ? 'Resetting returns this game to the default Proton build, which is older than the current one. Your saves stay in place.'
              : `This game last ran with ${currentLabel}. Older Proton may not start it; your saves stay in place.`}
          </p>
          <div className="mt-2 flex gap-2">
            <FocusButton scrollOnFocus focusKey={FK('confirm')} disabled={busy} onPress={() => void apply(pending.layer, true, pending.returnFocus)}>Use it anyway</FocusButton>
            <FocusButton scrollOnFocus focusKey={FK('cancel')} onPress={() => { setFocusAfter(pending.returnFocus); setPending(null); }}>Cancel</FocusButton>
          </div>
        </div>
      ) : null}

      <div className="mt-3">
        <h3 className="text-[0.85em] font-semibold text-fg">Toggles</h3>
        <ul className="mt-1.5 space-y-1.5">
          {view.toggles.map(t => {
            const eff = view.effective.toggles[t.id];
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-2">
                <FocusButton scrollOnFocus focusKey={FK(`toggle::${t.id}`)} ariaLabel={t.label} pressed={t.on} disabled={disabled || !t.supported} onPress={() => void change(l => { l.toggles = { ...(l.toggles ?? {}), [t.id]: !t.on }; }, false, FK(`toggle::${t.id}`))}>{`${t.label}: ${t.on ? 'On' : 'Off'}`}</FocusButton>
                {!t.supported ? <span className="text-[0.78em] text-muted">Not supported by {currentLabel}</span> : <SourceTag source={eff?.source} />}
                {layer.toggles && t.id in layer.toggles ? (
                  <FocusButton scrollOnFocus focusKey={FK(`reset::toggle::${t.id}`)} ariaLabel={`Reset ${t.label}`} disabled={disabled} onPress={() => void change(l => { delete l.toggles?.[t.id]; }, false, FK(`toggle::${t.id}`))}>Reset</FocusButton>
                ) : null}
                {t.id === COMMUNITY_FIXES && view.communityFix ? <p className="w-full text-[0.78em] text-muted">{communityFixText(view.communityFix.hasFix, t.on)}</p> : null}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-3">
        <FocusButton scrollOnFocus focusKey={FK('advanced')} expanded={advanced} onPress={() => setAdvanced(a => !a)}>{`Advanced ${advanced ? '(hide)' : '(show)'}`}</FocusButton>
        {advanced ? (
          <div className="mt-2 space-y-4" data-testid="launch-settings-advanced">
            <div>
              <h3 className="text-[0.85em] font-semibold text-fg">Environment variables</h3>
              <ul className="mt-1.5 space-y-1">
                {Object.entries(view.effective.env).map(([name, a]) => (
                  <li key={name} className="flex flex-wrap items-center gap-2 text-[0.85em]">
                    <span className="font-mono">{name}={a.value}</span><SourceTag source={a.source} />
                    {layer.env && name in layer.env ? <FocusButton scrollOnFocus focusKey={FK(`reset::env::${name}`)} ariaLabel={`Reset ${name}`} disabled={disabled} onPress={() => void change(l => { delete l.env?.[name]; }, false, FK('env::name'))}>Reset</FocusButton> : null}
                  </li>
                ))}
                {Object.entries(layer.env ?? {}).filter(([, v]) => v === null).map(([name]) => (
                  <li key={`unset-${name}`} className="flex flex-wrap items-center gap-2 text-[0.85em]">
                    <span className="font-mono">{name} (unset)</span><span className="text-[0.75em] text-muted-2">Your change</span>
                    <FocusButton scrollOnFocus focusKey={FK(`reset::env::${name}`)} ariaLabel={`Reset ${name}`} disabled={disabled} onPress={() => void change(l => { delete l.env?.[name]; }, false, FK('env::name'))}>Reset</FocusButton>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Field focusKey={FK('env::name')} label="Variable name" value={envName} onChange={(v) => { setEnvName(v); setProblem('env', ''); }} disabled={disabled} />
                <Field focusKey={FK('env::value')} label="Value" value={envValue} onChange={(v) => { setEnvValue(v); setProblem('env', ''); }} disabled={disabled || envUnset} />
                <FocusButton scrollOnFocus focusKey={FK('env::unset')} pressed={envUnset} disabled={disabled} onPress={() => setEnvUnset(u => !u)}>Unset</FocusButton>
                <FocusButton scrollOnFocus focusKey={FK('env::add')} disabled={disabled} onPress={addEnv}>Add variable</FocusButton>
              </div>
              {problems.env ? <p role="alert" className={`mt-1 text-[0.78em] text-danger`}>{problems.env}</p> : null}
            </div>
            {(['addArgs', 'removeArgs'] as const).map(key => {
              const isAdd = key === 'addArgs';
              const text = isAdd ? addArg : removeArg;
              const setText = isAdd ? setAddArg : setRemoveArg;
              const title = isAdd ? 'Arguments to add' : 'Arguments to remove';
              return (
                <div key={key}>
                  <h3 className="text-[0.85em] font-semibold text-fg">{title}</h3>
                  <ul className="mt-1.5 space-y-1">
                    {view.effective[key].map((a, i) => (
                      <li key={`${a.value}-${i}`} className="flex flex-wrap items-center gap-2 text-[0.85em]">
                        <span className="font-mono">{a.value}</span><SourceTag source={a.source} />
                        {a.source.kind === 'user' ? <FocusButton scrollOnFocus focusKey={FK(`reset::${key}::${i}`)} ariaLabel={`Reset ${a.value}`} disabled={disabled} onPress={() => void change(l => { l[key] = (l[key] ?? []).filter(x => x !== a.value); }, false, FK(`${key}::input`))}>Reset</FocusButton> : null}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Field focusKey={FK(`${key}::input`)} label={title} value={text} onChange={(v) => { setText(v); setProblem(key, ''); }} disabled={disabled} />
                    <FocusButton scrollOnFocus focusKey={FK(`${key}::add`)} disabled={disabled} onPress={() => addArgTo(key, text, () => setText(''))}>{isAdd ? 'Add argument' : 'Remove argument'}</FocusButton>
                  </div>
                  {problems[key] ? <p role="alert" className={`mt-1 text-[0.78em] text-danger`}>{problems[key]}</p> : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="mt-4">
        <FocusButton scrollOnFocus variant="danger" focusKey={FK('reset-all')} disabled={disabled || !view.userLayer} onPress={() => void apply(null, false, FK('advanced'))}>Reset all my changes</FocusButton>
      </div>
    </section>
  );
}

function RunnerOption({ id, label, selected, disabled, onPick }: {
  id: string; label: string; selected: boolean; disabled: boolean; onPick: () => void;
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ focusKey: FK(`runner::${id}`), onEnterPress: disabled ? undefined : onPick, onFocus: centerOnFocus });
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} type="button" role="radio" aria-checked={selected} data-focusable="true" data-focus-key={FK(`runner::${id}`)}
      disabled={disabled} onClick={onPick}
      className={`focus-ring rounded-sm2 border px-3 py-1.5 text-[0.85em] disabled:cursor-not-allowed disabled:opacity-50 ${selected ? 'border-info text-fg' : 'border-line text-fg-2'} ${focused ? 'bg-surface-2 is-focused' : ''}`}>
      {label}
    </button>
  );
}
