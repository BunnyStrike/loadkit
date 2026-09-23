import { useEffect, useState } from 'react';
import { useStore } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { Session } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { VirtualKeyboard } from '../components/VirtualKeyboard';
import { PhoneSignIn } from '../components/PhoneSignIn';
import { modalityAtom } from '../input/inputMode';
import { Screen } from '../components/Screen';

type FieldId = 'email' | 'password' | 'name';

function Field({ id, label, type, value, onChange, onOpenOsk }: {
  id: FieldId; label: string; type: string; value: string; onChange: (v: string) => void; onOpenOsk: () => void;
}) {
  // Gamepad focus (norigin onFocus/onEnterPress) or a real DOM focus both call onOpenOsk,
  // which is gamepad-gated by the parent — mouse/keyboard focus is a no-op. Mirrors Library's SearchField.
  // Explicit focusKey (`login-${id}`) so the screen can target a specific field programmatically
  // (see the mount-focus effect below) instead of relying on Norigin's auto-generated key.
  const { ref, focused } = useFocusable({ focusKey: `login-${id}`, onEnterPress: onOpenOsk, onFocus: onOpenOsk });
  return (
    <label className="flex flex-col gap-1.5">
      <span className="font-display text-[0.72em] font-medium uppercase tracking-wide text-muted">{label}</span>
      <input
        ref={ref as unknown as React.RefObject<HTMLInputElement>}
        data-testid={`login-${id}`} type={type} value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onOpenOsk}
        className={`focus-ring rounded-sm2 border border-line bg-[rgba(20,23,30,0.8)] px-3.5 py-2.5 text-[0.9em]
          outline-hidden transition-colors placeholder:text-muted-2 ${focused ? 'is-focused' : 'focus-within:border-line-strong'}`}
      />
    </label>
  );
}

function Btn({ id, label, variant = 'secondary', type = 'button', onPress }: {
  id: string; label: string; variant?: 'primary' | 'secondary'; type?: 'button' | 'submit'; onPress: () => void;
}) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} type={type} data-testid={id} onClick={type === 'submit' ? undefined : onPress}
      className={`focus-ring rounded-sm2 px-5 py-2.5 font-display text-[0.82em] font-semibold uppercase tracking-wide
        transition-colors ${variant === 'primary' ? 'bg-accent text-accent-ink' : 'border border-line-strong bg-surface text-fg hover:bg-surface-2'}
        ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

export function Login({ onAuthed, onBack }: { onAuthed: (s: Session) => void; onBack: () => void }) {
  const store = useStore();
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [oskField, setOskField] = useState<FieldId | null>(null);
  useEffect(() => store.sub(modalityAtom, () => {
    if (store.get(modalityAtom) !== 'gamepad') setOskField(null);
  }), [store]);

  // A FocusProvider value that was never registered via useFocusable is a dead focus key (see
  // RecipeView.tsx) — Login previously passed the hardcoded string "login" straight to
  // FocusProvider without ever calling useFocusable for it. Give it a real root, matching every
  // other screen.
  const { ref, focusKey } = useFocusable({
    focusKey: 'login-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });

  // Login previously called setFocus NOWHERE — this is the worst case of the fleet-wide
  // no-initial-focus bug: a controller-only user has no way to reach ANY field, so sign-in is
  // completely unreachable without a mouse/keyboard. Focus the email field directly on mount —
  // it's the one field present in both sign-in and sign-up mode (name only appears in sign-up,
  // password comes after), so it's the sensible first stop regardless of which mode is active.
  useEffect(() => { setFocus('login-email'); }, []);

  // Only the gamepad needs the on-screen keyboard; mouse/keyboard type directly.
  const openOsk = (f: FieldId) => { if (store.get(modalityAtom) === 'gamepad') setOskField(f); };
  const setters: Record<FieldId, (v: string) => void> = { email: setEmail, password: setPassword, name: setName };
  const values: Record<FieldId, string> = { email, password, name };

  async function submit() {
    if (!window.loadkit || busy || !email || !password) return;
    setBusy(true);
    setError(null);
    const res = mode === 'sign-in'
      ? await window.loadkit.signIn(email, password)
      : await window.loadkit.signUp(email, password, name || undefined);
    setBusy(false);
    if (res.ok && res.session) onAuthed(res.session);
    else setError(res.error ?? 'Something went wrong.');
  }

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="reading" align="center" className="gap-5">
        <div>
          <h1 className="font-display text-[1.4em] font-semibold text-fg">{mode === 'sign-in' ? 'Sign in to Loadkit' : 'Create your Loadkit account'}</h1>
          <p className="mt-1 text-[0.85em] text-muted">Use your Loadkit email and password, or scan the code with your phone. Connect Steam from Account after signing in to sync your games.</p>
        </div>
        <div className="grid items-start gap-8 md:grid-cols-[minmax(0,1fr)_auto]">
          <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <div className="flex flex-col gap-3.5">
              {mode === 'sign-up' && <Field id="name" label="Name (optional)" type="text" value={name} onChange={setName} onOpenOsk={() => openOsk('name')} />}
              <Field id="email" label="Email" type="email" value={email} onChange={setEmail} onOpenOsk={() => openOsk('email')} />
              <Field id="password" label="Password" type="password" value={password} onChange={setPassword} onOpenOsk={() => openOsk('password')} />
            </div>
            {error && <div data-testid="login-error" className="text-[0.82em] text-[color:var(--danger,#ff5f6d)]">{error}</div>}
            <div className="flex items-center gap-3">
              <Btn type="submit" id="login-submit" label={mode === 'sign-in' ? 'Sign in' : 'Sign up'} variant="primary" onPress={submit} />
              <Btn id="login-back" label="Back" onPress={onBack} />
            </div>
            <button type="button" data-testid="login-toggle-mode" onClick={() => { setMode((m) => (m === 'sign-in' ? 'sign-up' : 'sign-in')); setError(null); }}
              className="self-start text-[0.8em] text-muted underline-offset-4 hover:text-fg hover:underline">
              {mode === 'sign-in' ? 'Need an account? Sign up' : 'Have an account? Sign in'}
            </button>
          </form>
          <PhoneSignIn onAuthed={onAuthed} />
        </div>
        {oskField && (
          <div className="mt-2">
            <VirtualKeyboard value={values[oskField]} onChange={setters[oskField]} onClose={() => setOskField(null)} />
          </div>
        )}
      </Screen>
    </FocusProvider>
  );
}
