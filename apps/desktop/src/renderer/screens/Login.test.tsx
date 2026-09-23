import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { Login } from './Login';
import { modalityAtom } from '../input/inputMode';
import type { InputModality, Session } from '@shared/types';

// Login previously called setFocus NOWHERE — a controller-only user landed here with no field
// focused and no way to sign in. Mock only `setFocus` (useFocusable/init stay real) so we can
// assert WHICH field gets focused on mount, without depending on jsdom's lack of a layout engine.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn() };
});

init({ debug: false });

function stubLoadkit(over: Partial<Window['loadkit']> = {}) {
  (window as unknown as { loadkit: unknown }).loadkit = {
    signIn: vi.fn().mockResolvedValue({ ok: true, session: { userId: 'u1', email: 'a@b.com' } }),
    signUp: vi.fn().mockResolvedValue({ ok: true, session: { userId: 'u1', email: 'a@b.com' } }),
    startDeviceLogin: vi.fn().mockResolvedValue(null),
    pollDeviceLogin: vi.fn(),
    cancelDeviceLogin: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  return (window as unknown as { loadkit: Window['loadkit'] }).loadkit;
}

// PhoneSignIn's useDeviceLogin kicks off `startDeviceLogin()` in a mount effect, and every test
// stubs it to resolve (never to hang), so the state update it produces always lands eventually —
// just not within the synchronous render. Flush that pending microtask under `act` here so no
// test observes it firing after the test (and RTL) already tore down, which React logs as an
// "update not wrapped in act" warning.
async function renderLogin(onAuthed: (s: Session) => void = () => {}, modality: InputModality = 'mouse') {
  const store = createStore();
  store.set(modalityAtom, modality);
  const result = render(<Provider store={store}><Login onAuthed={onAuthed} onBack={() => {}} /></Provider>);
  await act(async () => {});
  return result;
}

describe('Login', () => {
  beforeEach(() => { stubLoadkit(); vi.mocked(setFocus).mockClear(); });

  it('focuses the email field on mount (the worst case of the no-initial-focus bug: NO field was ever focused)', async () => {
    await renderLogin();
    expect(setFocus).toHaveBeenCalledWith('login-email');
  });

  it('signs in with the entered credentials and calls onAuthed with the session', async () => {
    const onAuthed = vi.fn();
    const lk = stubLoadkit();
    await renderLogin(onAuthed);
    fireEvent.change(screen.getByTestId('login-email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => expect(onAuthed).toHaveBeenCalledWith({ userId: 'u1', email: 'a@b.com' }));
    expect(lk.signIn).toHaveBeenCalledWith('a@b.com', 'pw');
  });

  it('submits through the native form without a separate click', async () => {
    const onAuthed = vi.fn();
    await renderLogin(onAuthed);
    fireEvent.change(screen.getByTestId('login-email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: 'pw' } });
    const form = screen.getByTestId('login-email').closest('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    await waitFor(() => expect(onAuthed).toHaveBeenCalledOnce());
  });

  it('shows the error and does not call onAuthed when auth fails', async () => {
    const onAuthed = vi.fn();
    stubLoadkit({ signIn: vi.fn().mockResolvedValue({ ok: false, error: 'authentication failed (401)' }) });
    await renderLogin(onAuthed);
    fireEvent.change(screen.getByTestId('login-email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: 'bad' } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => expect(screen.getByTestId('login-error').textContent).toContain('authentication failed'));
    expect(onAuthed).not.toHaveBeenCalled();
  });

  it('switches to sign-up mode and calls signUp', async () => {
    const onAuthed = vi.fn();
    const lk = stubLoadkit();
    await renderLogin(onAuthed);
    fireEvent.click(screen.getByTestId('login-toggle-mode'));
    fireEvent.change(screen.getByTestId('login-email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => expect(lk.signUp).toHaveBeenCalledWith('a@b.com', 'pw', undefined));
    expect(onAuthed).toHaveBeenCalled();
  });

  it('opens the on-screen keyboard on GAMEPAD field focus and types into the field', async () => {
    await renderLogin(() => {}, 'gamepad');
    expect(screen.queryByRole('button', { name: 'a' })).toBeNull(); // no OSK until a field is focused
    fireEvent.focus(screen.getByTestId('login-email'));
    fireEvent.click(screen.getByRole('button', { name: 'a' })); // an OSK key appends to the focused field
    expect((screen.getByTestId('login-email') as HTMLInputElement).value).toBe('a');
  });

  it('does NOT open the on-screen keyboard on MOUSE focus', async () => {
    await renderLogin(() => {}, 'mouse');
    fireEvent.focus(screen.getByTestId('login-email'));
    expect(screen.queryByRole('button', { name: 'a' })).toBeNull();
  });

  it('shows the phone sign-in panel beside the form', async () => {
    await renderLogin();
    expect(screen.getByLabelText('Sign in with your phone')).toBeTruthy();
    expect(screen.getByTestId('login-email')).toBeTruthy();
  });

  it('signs in when the phone approves', async () => {
    const onAuthed = vi.fn();
    stubLoadkit({
      startDeviceLogin: vi.fn().mockResolvedValue({ userCode: 'WDJBMJHT', verificationUriComplete: 'https://x/device?user_code=WDJBMJHT', expiresAt: new Date(Date.now() + 600_000).toISOString(), interval: 0 }),
      pollDeviceLogin: vi.fn().mockResolvedValue({ status: 'approved', session: { userId: 'u9', email: 'phone@b.com' } }),
    });
    await renderLogin(onAuthed);
    await waitFor(() => expect(onAuthed).toHaveBeenCalledWith({ userId: 'u9', email: 'phone@b.com' }));
  });
});
