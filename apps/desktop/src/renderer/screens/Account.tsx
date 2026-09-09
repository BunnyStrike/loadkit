import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { Session } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { Screen } from '../components/Screen';

function Btn({ id, label, variant = 'secondary', onPress, focusKey }: {
  id: string; label: string; variant?: 'primary' | 'secondary'; onPress: () => void; focusKey?: string;
}) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
  return (
    <button ref={ref} data-testid={id} onClick={onPress}
      className={`focus-ring rounded-sm2 px-5 py-2.5 font-display text-[0.82em] font-semibold uppercase tracking-wide
        transition-colors ${variant === 'primary' ? 'bg-accent text-accent-ink' : 'border border-line-strong bg-surface text-fg hover:bg-surface-2'}
        ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

const SIGNOUT_FOCUS_KEY = 'account-signout';
const BACK_FOCUS_KEY = 'account-back';

export function Account({ session, onBack, onSignedOut }: {
  session: Session; onBack: () => void; onSignedOut: () => void;
}) {
  const [busy, setBusy] = useState(false);

  // A FocusProvider value that was never registered via useFocusable is a dead focus key (see
  // RecipeView.tsx) — Account previously passed the hardcoded string "account" straight to
  // FocusProvider and never called setFocus at all, so a controller-only user landed here with
  // nothing focused and no way to reach Sign out or Back. Give it a real root (kept below as the
  // FocusProvider context value / trackChildren anchor), but focus the Sign out button directly
  // on mount rather than the root itself: CDP measurement of Library's equivalent "focus the
  // root and hope it delegates" pattern, with an empty catalog, showed focus landing on and
  // staying on the empty root container with arrow keys doing nothing. A container only
  // delegates if it already has a registered focusable child at the moment setFocus resolves —
  // targeting the real leaf directly is the safe version of "give this screen an initial focus."
  const { ref, focusKey } = useFocusable({
    focusKey: 'account-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(SIGNOUT_FOCUS_KEY); }, []);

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
      <Screen ref={ref} width="narrow" align="center" className="gap-6">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-accent font-display text-[1.4em] font-semibold text-accent-ink">
            {initial}
          </div>
          <div className="flex flex-col">
            {session.name && <span className="font-display text-[1.05em] font-semibold text-fg">{session.name}</span>}
            <span className="text-[0.9em] text-muted">{session.email}</span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Btn id="account-signout" label="Sign out" variant="primary" onPress={signOut} focusKey={SIGNOUT_FOCUS_KEY} />
          <Btn id="account-back" label="Back" onPress={onBack} focusKey={BACK_FOCUS_KEY} />
        </div>
      </Screen>
    </FocusProvider>
  );
}
