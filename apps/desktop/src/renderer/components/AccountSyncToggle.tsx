import { useEffect, useRef, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { SyncStore } from '@shared/account-sync';
type Props = {
  store: SyncStore;
  onChange: (enabled: boolean) => void;
  onResume?: () => Promise<void>;
};
export function AccountSyncToggle(props: Props) {
  return window.loadkit?.accountSync ? <Toggle {...props} /> : null;
}
function Toggle({ store, onChange, onResume }: Props) {
  const api = window.loadkit?.accountSync;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const mounted = useRef(false);
  const working = useRef(false);
  useEffect(() => {
    mounted.current = true;
    api
      ?.get()
      .then((settings) => {
        if (mounted.current) {
          setEnabled(settings[store]);
          onChange(settings[store]);
        }
      })
      .catch(() => {
        if (mounted.current) setError(true);
      });
    return () => {
      mounted.current = false;
    };
  }, [api, store, onChange]);
  async function toggle() {
    if (!api || working.current) return;
    working.current = true;
    setBusy(true);
    setError(false);
    try {
      const settings =
        enabled === null ? await api.get() : await api.set(store, !enabled);
      if (mounted.current) {
        setEnabled(settings[store]);
        onChange(settings[store]);
      }
      if (settings[store] && enabled !== null) await onResume?.();
    } catch {
      if (mounted.current) setError(true);
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const { ref, focused } = useFocusable({
    focusKey: `${store}-sync`,
    onEnterPress: toggle,
  });
  if (!api) return null;
  const label = store === 'gog' ? 'GOG' : store === 'epic' ? 'Epic' : 'Steam';
  return (
    <div className="mt-4 space-y-2">
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-label={`Sync ${label} library`}
        aria-checked={enabled === true}
        aria-busy={busy}
        aria-disabled={busy}
        data-focusable="true"
        onClick={toggle}
        className={`focus-ring flex w-full items-center gap-3 rounded-sm2 border border-line-strong bg-surface px-4 py-3 text-fg ${focused ? 'is-focused' : ''}`}
      >
        <span
          aria-hidden="true"
          className={`flex h-6 w-11 shrink-0 items-center rounded-full px-1 ${enabled ? 'bg-accent justify-end' : 'bg-surface-2 justify-start'}`}
        >
          <span
            className={`h-4 w-4 rounded-full ${enabled ? 'bg-accent-ink' : 'bg-muted'}`}
          />
        </span>
        <span>
          Sync library:{' '}
          {enabled === null ? 'Check settings' : enabled ? 'On' : 'Off'}
        </span>
      </button>
      {enabled === false && <p className="text-[0.82em] text-muted">Sync is paused on all your devices. Your connection and saved games stay available.</p>}
      {error && (
        <p role="alert" className="text-muted">
          Could not update sync settings. Select the switch to try again.
        </p>
      )}
    </div>
  );
}
