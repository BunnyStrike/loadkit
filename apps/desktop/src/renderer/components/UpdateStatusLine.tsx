import { useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { InstallUpdateResult, UpdateStatus } from '@shared/types';
import { useHoverFocus } from '../lib/useHoverFocus';

export const UPDATE_READY_FOCUS_KEY = 'update-ready';

export type InstallNow = () => Promise<InstallUpdateResult>;

const defaultInstallNow: InstallNow = () =>
  window.loadkit?.installUpdateNow ? window.loadkit.installUpdateNow() : Promise.resolve({ kind: 'not-ready' });

/** The "Restart to update" state machine, shared by the header action and the Settings row.
 *  `installing` is sticky on purpose: on success the app is quitting, and a second press would
 *  hit electron-updater's "install call ignored" path for nothing. A `failed` or `not-ready`
 *  answer returns the wording to the truth that still holds: it applies when you quit. */
export function useInstallNow(installNow: InstallNow = defaultInstallNow) {
  const [state, setState] = useState<'idle' | 'installing' | 'failed'>('idle');
  const press = () => {
    if (state === 'installing') return;
    setState('installing');
    installNow()
      .then((r) => { if (r.kind !== 'installing') setState('failed'); })
      .catch(() => setState('failed'));
  };
  const text = (version: string): string =>
    state === 'installing' ? `Restarting to update to ${version}...`
      : state === 'failed' ? `Couldn't restart now - ${version} applies when you quit`
      : `Update ${version} ready - restart to update`;
  return { state, press, text };
}

function label(status: UpdateStatus): string | null {
  switch (status.kind) {
    case 'idle': return null;
    case 'downloading':
      return typeof status.progress === 'number'
        ? `Downloading update ${status.version}... ${status.progress}%`
        : `Downloading update ${status.version}...`;
    // Handled by UpdateReadyAction below; unreachable here, kept for exhaustiveness.
    case 'ready': return null;
    case 'just-updated': return `Updated to ${status.version}`;
    case 'available-manual': return `Version ${status.version} available at getloadkit.com`;
  }
}

/**
 * The one interactive state. Its OWN component so `useFocusable` runs only while the button is
 * rendered — a hook paired with a conditional element registers a node-less focusable that eats
 * D-pad focus (the empty-Shelf / Games-Remove bug class). Non-blocking by design: it is a header
 * button the user can ignore, never a modal, and nothing here calls setFocus on itself.
 */
function UpdateReadyAction({ version, installNow, onInstallStart }: {
  version: string; installNow: InstallNow; onInstallStart?: (version: string) => void;
}) {
  const { press, text } = useInstallNow(installNow);
  const go = () => { onInstallStart?.(version); press(); };
  const { ref, focused, focusKey } = useFocusable({ focusKey: UPDATE_READY_FOCUS_KEY, onEnterPress: go });
  const onHover = useHoverFocus(focusKey);
  return (
    <button ref={ref} data-focusable="true" onClick={go} onMouseEnter={onHover} data-testid="update-ready-action"
      className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-3 py-1.5 font-display text-[0.7em]
        font-semibold uppercase tracking-wider text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      {text(version)}
    </button>
  );
}

/** Quiet and non-interactive for every state but `ready`: there is nothing to press, so there is
 *  nothing here for the spatial-navigation layer to focus. `ready` renders the one action. */
export function UpdateStatusLine({ status, installNow = defaultInstallNow, onInstallStart }: {
  status: UpdateStatus;
  /** Injectable for tests; production takes the preload IPC. */
  installNow?: InstallNow;
  /** Fired with the version the instant the user presses Restart, so App can raise the
   *  full-screen updating overlay. The actual install still runs through `useInstallNow`. */
  onInstallStart?: (version: string) => void;
}) {
  if (status.kind === 'ready') return <UpdateReadyAction version={status.version} installNow={installNow} onInstallStart={onInstallStart} />;
  const text = label(status);
  if (!text) return null;
  return (
    <span className="font-display text-[0.7em] uppercase tracking-wider text-muted" role="status">
      {text}
    </span>
  );
}
