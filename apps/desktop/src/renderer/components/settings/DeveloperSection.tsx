import { useEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { DeveloperHistoryEntry, DeveloperKey, DeveloperStatus, LoadkitApi } from '@shared/types';
import { FocusButton } from '../FocusButton';
import { QrCode } from '../QrCode';
import { minutesLeft, useNow } from '../../lib/useDeveloperClock';
import { DeveloperAddKey } from './DeveloperAddKey';
import { FirewallNote, KeyFolderProblems } from './DeveloperNotes';
import { DeveloperTools, FIRST_TOOL_FOCUS_KEY } from './DeveloperTools';

export const DEVELOPER_HIDE_FOCUS_KEY = 'settings-developer-hide';
export const DEVELOPER_SWITCH_FOCUS_KEY = 'settings-developer-switch';
export const DEVELOPER_ADD_KEY_FOCUS_KEY = 'settings-developer-add-key';
export const DEVELOPER_DEVTOOLS_FOCUS_KEY = 'settings-developer-devtools';
export const DEVELOPER_DEVTOOLS_CANCEL_FOCUS_KEY = 'settings-developer-devtools-cancel';
export const DEVELOPER_DEVTOOLS_RESTART_FOCUS_KEY = 'settings-developer-devtools-restart';
const RESTART_STALL_MS = 30_000;
export const DEVELOPER_REUSE_FOCUS_KEY = 'settings-developer-reuse';
const removeKey = (fp: string) => `settings-developer-remove-${fp}`;
const reuseKeyFocus = (fp: string) => `settings-developer-use-${fp}`;

type Api = LoadkitApi['developer'];

/** The DevTools restart button. Pressing it asks first: the restart quits Loadkit and Steam reopens it
 *  a few seconds later, which on the TV looks like a crash. */
function DevtoolsRestart({ on, label, onRestart }: { on: boolean; label: string; onRestart: () => Promise<boolean> }) {
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'restarting'>('idle');
  const first = useRef(true);
  // Whenever a panel unmounts, hand focus to a real control (the switch stays mounted during the restart).
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setFocus(phase === 'confirm' ? DEVELOPER_DEVTOOLS_CANCEL_FOCUS_KEY : phase === 'idle' ? DEVELOPER_DEVTOOLS_FOCUS_KEY : DEVELOPER_SWITCH_FOCUS_KEY);
  }, [phase]);

  const [stalled, setStalled] = useState(false);
  // If the app is somehow still here well after the restart was accepted, give the button back.
  useEffect(() => {
    if (phase !== 'restarting') return;
    const t = setTimeout(() => { setStalled(true); setPhase('idle'); }, RESTART_STALL_MS);
    return () => clearTimeout(t);
  }, [phase]);

  const restart = () => {
    setStalled(false);
    setPhase('restarting');
    void onRestart().then((ok) => { if (!ok) setPhase('idle'); });
  };

  if (phase === 'restarting') return <p role="status" className="text-muted">Restarting Loadkit…</p>;
  if (phase === 'idle') {
    return (
      <div>
        {stalled && <p role="status" className="text-muted">Loadkit didn't restart. Try again, or quit and reopen it.</p>}
        <FocusButton focusKey={DEVELOPER_DEVTOOLS_FOCUS_KEY} scrollOnFocus variant="ghost" onPress={() => setPhase('confirm')}>{label}</FocusButton>
      </div>
    );
  }
  return (
    <div>
      <p className="text-muted">Loadkit will close and reopen through Steam in a few seconds to turn {on ? 'on' : 'off'} DevTools.</p>
      <div className="mt-2 flex flex-wrap gap-3">
        <FocusButton focusKey={DEVELOPER_DEVTOOLS_RESTART_FOCUS_KEY} scrollOnFocus onPress={restart}>Restart</FocusButton>
        <FocusButton focusKey={DEVELOPER_DEVTOOLS_CANCEL_FOCUS_KEY} scrollOnFocus variant="ghost" onPress={() => setPhase('idle')}>Cancel</FocusButton>
      </div>
    </div>
  );
}

const EVENT_TEXT: Record<DeveloperHistoryEntry['event'], string> = {
  on: 'Access turned on', off: 'Access turned off', timeout: 'Access timed out', extended: 'Added an hour',
  login: 'Someone logged in', 'key-added': 'Key added', 'key-removed': 'Key removed',
  'mode-on': 'Developer mode turned on', 'mode-off': 'Developer mode turned off', 'tool-on': 'Tool turned on', 'tool-off': 'Tool turned off',
};

const panel = 'rounded-tile border border-line bg-surface/80 p-5';
const heading = 'font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg';

/** The Developer settings pane: the access switch, the keys that may log in, and what happened. */
export function DeveloperSection({ status, api, onHide }: { status: DeveloperStatus | null; api: Api; onHide: () => void }) {
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<DeveloperKey[] | null>(null);
  // The access state the logs were cleared under; the note is stale once access changes.
  const [clearedWhile, setClearedWhile] = useState<boolean | null>(null);

  // Opening the pane puts focus on the first tool switch (or the LAN switch without tools), a real leaf.
  // Mount only: the add-key screen places its own focus, and leaving it hands focus to Add a key.
  const hasTools = !!status?.tools;
  useEffect(() => { setFocus(hasTools ? FIRST_TOOL_FOCUS_KEY : DEVELOPER_SWITCH_FOCUS_KEY); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!status) return null;
  const { access } = status;

  const run = (p: Promise<{ ok: true } | { ok: false; error: string }>) => {
    setError(null);
    void p.then((r) => { if (!r.ok) setError(r.error); }).catch(() => setError('Could not reach Loadkit.'));
  };

  const onSwitch = () => {
    if (access.on) {
      // The on-panel (Add an hour / Turn off) unmounts; the switch stays, so it keeps focus.
      setFocus(DEVELOPER_SWITCH_FOCUS_KEY);
      run(api.setAccess(false));
    } else {
      run(api.setAccess(true));
    }
  };
  // Resolves true once main accepted the restart (the app is about to go away), false if it refused.
  const setDevtools = (on: boolean): Promise<boolean> => {
    setError(null);
    return api.setDevtools(on)
      .then((r) => { if (!r.ok) setError(r.error); return r.ok; })
      .catch(() => { setError('Could not reach Loadkit.'); return false; });
  };
  const turnOff = () => { setFocus(DEVELOPER_SWITCH_FOCUS_KEY); run(api.setAccess(false)); };

  const addKey = () => {
    setError(null);
    void api.startPairing().then((r) => {
      if (r.ok) setAdding(true); else setError(r.error);
    }).catch(() => setError('Could not reach Loadkit.'));
  };
  const closeAdd = () => { setAdding(false); setFocus(DEVELOPER_ADD_KEY_FOCUS_KEY); };

  const openReuse = () => {
    setError(null);
    void api.listExistingKeys().then(setExisting).catch(() => setError('Could not read the keys on this machine.'));
  };
  const reuse = (k: DeveloperKey) => {
    setFocus(DEVELOPER_REUSE_FOCUS_KEY);
    setError(null);
    void api.addExistingKey(k.fingerprint)
      .then((r) => (r.ok ? api.listExistingKeys().then(setExisting) : setError(r.error)))
      .catch(() => setError('Could not reach Loadkit.'));
  };
  const clearLogs = () => {
    setError(null);
    setClearedWhile(null);
    void api.clearLogs().then((r) => { if (r.ok) setClearedWhile(access.on); else setError(r.error); }).catch(() => setError('Could not reach Loadkit.'));
  };
  const remove = (k: DeveloperKey) => {
    setFocus(DEVELOPER_ADD_KEY_FOCUS_KEY);
    run(api.removeKey(k.fingerprint));
  };

  if (adding) return <DeveloperAddKey status={status} api={api} onDone={closeAdd} />;

  const mins = access.on && access.endsAt !== undefined ? minutesLeft(access.endsAt, now) : null;
  const shownError = access.error ?? error;
  const addedFingerprints = new Set(status.keys.map((k) => k.fingerprint));
  const reusable = existing?.filter((k) => !addedFingerprints.has(k.fingerprint)) ?? null;

  return (
    // Off limits to the agent: it can't change developer mode or its tools.
    <div className="flex flex-col gap-4" data-agent-off-limits>
      <DeveloperTools status={status} api={api} />

      <section aria-label="Developer access" className={panel}>
        <h2 className={heading}>LAN SSH (opt-in)</h2>
        <p className="mt-1.5 text-[0.82em] text-muted">Tailscale is the easier way in from anywhere (see Remote shell). This is for your home network: an SSH server that only takes keys you pair from this screen, and turns itself off after an hour.</p>
        {access.unavailableReason && <p data-testid="developer-access-unavailable" className="mt-3 text-[0.85em] text-muted">LAN SSH can&rsquo;t run here: {access.unavailableReason} The other tools still work.</p>}
        {!access.unavailableReason && <div className="mt-3">
          <FocusButton focusKey={DEVELOPER_SWITCH_FOCUS_KEY} scrollOnFocus ariaLabel="Developer access" pressed={access.on} testId="developer-switch"
            variant={access.on ? 'primary' : 'ghost'} onPress={onSwitch}>
            Developer access: {access.on ? 'On' : 'Off'}
          </FocusButton>
        </div>}

        {!access.on && !status.devtools.live && !access.unavailableReason && <p className="mt-3 text-[0.85em] text-muted">Developer access is off. Nothing is listening.</p>}
        {!access.on && status.devtools.live && (
          <div className="mt-3 text-[0.85em]">
            <p data-testid="developer-devtools-lingering" className="text-muted">DevTools is still allowed until Loadkit restarts.</p>
            <div className="mt-2">
              <DevtoolsRestart on={false} label="Restart to turn off" onRestart={() => setDevtools(false)} />
            </div>
          </div>
        )}

        {access.on && (
          <div className="mt-3 flex flex-wrap items-start gap-5">
            {access.command && <QrCode text={access.command} alt="QR code of the ssh command" size={160} />}
            <div className="min-w-0 text-[0.85em]">
              {access.command && <code data-testid="developer-command" className="block break-all font-mono text-fg">{access.command}</code>}
              {/* An error (a stuck unit that would not stop) replaces the countdown: "Turns off in 0 min" would be a lie. */}
              {!access.error && mins !== null && <p data-testid="developer-countdown" className="mt-2 text-muted">Turns off in {mins} min</p>}
              {status.logScriptPath && (
                <p data-testid="developer-logs-hint" className="mt-2 text-muted">
                  Live logs: run <code className="font-mono text-fg">loadkit-logs</code> in your SSH session (full path: <code className="break-all font-mono text-fg">{status.logScriptPath}</code>)
                </p>
              )}
              {status.devtools.live && status.devtools.tunnelCommand && (
                <div data-testid="developer-devtools" className="mt-2">
                  <p className="text-muted">DevTools is on. On your computer, run:</p>
                  <code data-testid="developer-devtools-command" className="block break-all font-mono text-fg">{status.devtools.tunnelCommand}</code>
                  <p className="text-muted">Then open chrome://inspect on your computer.</p>
                </div>
              )}
              <p className="mt-2 text-muted">This is your normal user. sudo only works if it has a password; run passwd once if you want root.</p>
              <div className="mt-3 flex flex-wrap gap-3">
                <FocusButton scrollOnFocus onPress={() => run(api.extend())}>Add an hour</FocusButton>
                {!status.devtools.live && (
                  <DevtoolsRestart on label="Allow DevTools" onRestart={() => setDevtools(true)} />
                )}
                <FocusButton scrollOnFocus variant="danger" onPress={turnOff}>Turn off</FocusButton>
              </div>
            </div>
          </div>
        )}

        <div className="mt-3">
          <FocusButton scrollOnFocus variant="ghost" onPress={clearLogs}>Clear developer logs</FocusButton>
          {clearedWhile === access.on && <p role="status" data-testid="developer-logs-cleared" className="mt-2 text-[0.82em] text-muted">Developer logs cleared.</p>}
        </div>

        {shownError && <p role="alert" data-testid="developer-error" className="mt-3 text-[0.82em] text-danger">{shownError}</p>}
        {access.firewallBlocked && <FirewallNote command={access.firewallCommand} />}
      </section>

      <section aria-label="Keys" className={panel}>
        <h2 className={heading}>Keys</h2>
        <KeyFolderProblems problems={status.keyFolderProblems} />
        {status.keys.length === 0 && <p className="mt-2 text-[0.85em] text-muted">No keys yet. Only a key you add can log in.</p>}
        <ul className="mt-2 list-none space-y-2 p-0">
          {status.keys.map((k) => (
            <li key={k.fingerprint} className="flex flex-wrap items-center justify-between gap-3 text-[0.85em]">
              <span className="min-w-0 break-all"><span className="font-mono text-fg">{k.fingerprint}</span> <span className="text-muted">{k.type} {k.comment}</span></span>
              <FocusButton focusKey={removeKey(k.fingerprint)} scrollOnFocus variant="ghost" onPress={() => remove(k)}>Remove</FocusButton>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-3">
          <FocusButton focusKey={DEVELOPER_ADD_KEY_FOCUS_KEY} scrollOnFocus onPress={addKey}>Add a key</FocusButton>
          <FocusButton focusKey={DEVELOPER_REUSE_FOCUS_KEY} scrollOnFocus variant="ghost" onPress={openReuse}>Reuse a key already on this machine</FocusButton>
        </div>
        {reusable && (
          <div data-testid="developer-existing-keys" className="mt-3 text-[0.85em]">
            {reusable.length === 0 && <p className="text-muted">No other keys found on this machine.</p>}
            <ul className="list-none space-y-2 p-0">
              {reusable.map((k) => (
                <li key={k.fingerprint} className="flex flex-wrap items-center justify-between gap-3">
                  <span className="min-w-0 break-all"><span className="font-mono text-fg">{k.fingerprint}</span> <span className="text-muted">{k.type} {k.comment}</span></span>
                  <FocusButton focusKey={reuseKeyFocus(k.fingerprint)} scrollOnFocus onPress={() => reuse(k)}>Use this key</FocusButton>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section aria-label="History" className={panel}>
        <h2 className={heading}>History</h2>
        {status.history.length === 0 && <p className="mt-2 text-[0.85em] text-muted">Nothing yet.</p>}
        <ul className="mt-2 list-none space-y-1 p-0 text-[0.82em]">
          {status.history.map((h, i) => (
            <li key={`${h.at}-${i}`} className="text-muted">
              <time dateTime={new Date(h.at).toISOString()} className="mr-2 font-mono">{new Date(h.at).toLocaleString()}</time>
              <span className="text-fg">{EVENT_TEXT[h.event]}</span>{h.detail ? ` (${h.detail})` : ''}
            </li>
          ))}
        </ul>
      </section>

      <div>
        <FocusButton focusKey={DEVELOPER_HIDE_FOCUS_KEY} scrollOnFocus disabled={status.devtools.live} onPress={onHide}>Turn off developer mode</FocusButton>
        {!status.devtools.live && <p className="mt-2 text-[0.82em] text-muted">Turns off every tool and LAN SSH, and hides this section.</p>}
        {status.devtools.live && <p className="mt-2 text-[0.85em] text-muted">Restart Loadkit to fully turn off DevTools.</p>}
      </div>
    </div>
  );
}
