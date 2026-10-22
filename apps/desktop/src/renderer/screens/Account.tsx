import { useEffect, useMemo, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { SyncStore } from '@shared/account-sync';
import type { Session } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { ACCOUNT_BACK_FOCUS_KEY } from '../lib/focusKeys';
import { AccountSyncToggle } from '../components/AccountSyncToggle';
import { BattleNetRow } from '../components/BattleNetRow';
import { SteamAccountRow } from '../components/SteamAccountRow';
import { StoreLinkRow } from '../components/StoreLinkRow';
import { FocusButton } from '../components/FocusButton';
import { Screen } from '../components/Screen';

const SIGNOUT_FOCUS_KEY = 'account-signout';
const BACK_FOCUS_KEY = ACCOUNT_BACK_FOCUS_KEY;

export function Account({ session, onBack, onSignedOut, mode = 'desktop' }: {
  session: Session; onBack: () => void; onSignedOut: () => void; mode?: 'desktop' | 'big-picture';
}) {
  const [busy, setBusy] = useState(false);
  const [syncOn, setSyncOn] = useState<Record<SyncStore, boolean>>({ steam: false, gog: false, epic: false });
  const [ticks, setTicks] = useState<Record<SyncStore, number>>({ steam: 0, gog: 0, epic: 0 });
  // One stable pair of callbacks per store: the toggle re-reads its setting whenever `onChange` changes.
  const sync = useMemo(() => Object.fromEntries((['steam', 'gog', 'epic'] as SyncStore[]).map((store) => [store, {
    onChange: (enabled: boolean) => setSyncOn((prev) => prev[store] === enabled ? prev : { ...prev, [store]: enabled }),
    onResume: async () => setTicks((prev) => ({ ...prev, [store]: prev[store] + 1 })),
  }])) as Record<SyncStore, { onChange(enabled: boolean): void; onResume(): Promise<void> }>, []);
  const lk = window.loadkit;
  const first = lk?.steam ? 'steam' : lk?.gog ? 'gog' : lk?.epic ? 'epic' : 'battlenet';

  // Focus a registered, non-destructive leaf so controller navigation starts reliably.
  const { ref, focusKey } = useFocusable({
    focusKey: 'account-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(BACK_FOCUS_KEY); }, []);

  // Verification finishes in the browser; re-read the session when the member comes back.
  const [emailVerified, setEmailVerified] = useState(session.emailVerified);
  const [verifyOpened, setVerifyOpened] = useState(false);
  useEffect(() => { setEmailVerified(session.emailVerified); }, [session.emailVerified]);
  useEffect(() => {
    if (emailVerified !== false || !window.loadkit?.getSession) return;
    const refresh = () => {
      window.loadkit.getSession().then((s) => {
        if (s?.userId === session.userId && typeof s.emailVerified === 'boolean') setEmailVerified(s.emailVerified);
      }).catch(() => {});
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [emailVerified, session.userId]);
  async function openVerify() {
    if (!window.loadkit?.openAccountPage) return;
    await window.loadkit.openAccountPage().catch(() => {});
    setVerifyOpened(true);
  }

  async function signOut() {
    if (!window.loadkit || busy) return;
    setBusy(true);
    await window.loadkit.signOut();
    setBusy(false);
    onSignedOut();
  }
  const initial = (session.name || session.email || '?').trim().charAt(0).toUpperCase();
  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="mx-auto w-full max-w-[90em] gap-6 px-shell pb-8">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Account</h1>
            <p className="mt-2 text-[0.85em] text-muted">Your profile and connected game stores.</p>
          </div>
          <FocusButton testId="account-back" focusKey={BACK_FOCUS_KEY} onPress={onBack}>Back</FocusButton>
        </header>
        <div className="flex flex-wrap items-center gap-4 rounded-tile border border-line bg-surface/80 p-5">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-accent font-display text-[1.4em] font-semibold text-accent-ink">
            {initial}
          </div>
          <div className="flex min-w-0 flex-1 flex-col break-words">
            {session.name && <span className="font-display text-[1.05em] font-semibold text-fg">{session.name}</span>}
            <span className="text-[0.9em] text-muted">{session.email}</span>
            {emailVerified === true && <span data-testid="account-email-verified" className="text-[0.8em] text-muted">Verified</span>}
            {emailVerified === false && (
              <span data-testid="account-email-unverified" className="text-[0.8em] text-muted">
                Not verified. Price alerts can't email you yet.{verifyOpened ? ' Finish in your browser.' : ''}
              </span>
            )}
          </div>
          {emailVerified === false && <FocusButton testId="account-verify-email" focusKey="account-verify-email" onPress={openVerify}>Verify email</FocusButton>}
          <FocusButton testId="account-signout" focusKey={SIGNOUT_FOCUS_KEY} variant="danger" onPress={signOut}>Sign out</FocusButton>
        </div>
        <div>
          <h2 className="font-display text-[1.2em] font-semibold">Game stores</h2>
          <p className="mt-1 max-w-[65ch] text-[0.85em] text-muted">Connect stores once and every Loadkit device sees the same library. GOG and Epic sign-in stays securely on each device.</p>
        </div>
        <div className="overflow-hidden rounded-tile border border-line bg-surface/80">
          <SteamAccountRow key={session.userId} mode={mode} syncEnabled={syncOn.steam} resumeTick={ticks.steam} autoFocusPrimary={first === 'steam'} />
          <StoreLinkRow key={`epic-${session.userId}`} store="epic" syncEnabled={syncOn.epic} resumeTick={ticks.epic} autoFocusPrimary={first === 'epic'} />
          <StoreLinkRow key={`gog-${session.userId}`} store="gog" syncEnabled={syncOn.gog} resumeTick={ticks.gog} autoFocusPrimary={first === 'gog'} />
          <BattleNetRow autoFocusPrimary={first === 'battlenet'} />
        </div>
        {lk?.accountSync && <>
          <div>
            <h2 className="font-display text-[1.2em] font-semibold">Sync</h2>
            <p className="mt-1 max-w-[65ch] text-[0.85em] text-muted">Keep each store's library the same on every device you sign in to.</p>
          </div>
          <div className="flex max-w-[32em] flex-col gap-3">
            {lk.steam && <AccountSyncToggle store="steam" onChange={sync.steam.onChange} onResume={sync.steam.onResume} />}
            {lk.epic && <AccountSyncToggle store="epic" onChange={sync.epic.onChange} onResume={sync.epic.onResume} />}
            {lk.gog && <AccountSyncToggle store="gog" onChange={sync.gog.onChange} onResume={sync.gog.onResume} />}
          </div>
        </>}
      </Screen>
    </FocusProvider>
  );
}
