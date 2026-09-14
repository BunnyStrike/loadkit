import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
    ...over,
  };
  return (window as unknown as { loadkit: Window['loadkit'] }).loadkit;
}

function renderLogin(onAuthed: (s: Session) => void = () => {}, modality: InputModality = 'mouse') {
  const store = createStore();
  store.set(modalityAtom, modality);
  return render(<Provider store={store}><Login onAuthed={onAuthed} onBack={() => {}} /></Provider>);
}

describe('Login', () => {
  beforeEach(() => { stubLoadkit(); vi.mocked(setFocus).mockClear(); });

  it('focuses the email field on mount (the worst case of the no-initial-focus bug: NO field was ever focused)', () => {
    renderLogin();
    expect(setFocus).toHaveBeenCalledWith('login-email');
  });

  it('signs in with the entered credentials and calls onAuthed with the session', async () => {
    const onAuthed = vi.fn();
    const lk = stubLoadkit();
    renderLogin(onAuthed);
    fireEvent.change(screen.getByTestId('login-email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => expect(onAuthed).toHaveBeenCalledWith({ userId: 'u1', email: 'a@b.com' }));
    expect(lk.signIn).toHaveBeenCalledWith('a@b.com', 'pw');
  });

  it('submits through the native form without a separate click', async () => {
    const onAuthed = vi.fn();
    renderLogin(onAuthed);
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
    renderLogin(onAuthed);
    fireEvent.change(screen.getByTestId('login-email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: 'bad' } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => expect(screen.getByTestId('login-error').textContent).toContain('authentication failed'));
    expect(onAuthed).not.toHaveBeenCalled();
  });

  it('switches to sign-up mode and calls signUp', async () => {
    const onAuthed = vi.fn();
    const lk = stubLoadkit();
    renderLogin(onAuthed);
    fireEvent.click(screen.getByTestId('login-toggle-mode'));
    fireEvent.change(screen.getByTestId('login-email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => expect(lk.signUp).toHaveBeenCalledWith('a@b.com', 'pw', undefined));
    expect(onAuthed).toHaveBeenCalled();
  });

  it('opens the on-screen keyboard on GAMEPAD field focus and types into the field', () => {
    renderLogin(() => {}, 'gamepad');
    expect(screen.queryByRole('button', { name: 'a' })).toBeNull(); // no OSK until a field is focused
    fireEvent.focus(screen.getByTestId('login-email'));
    fireEvent.click(screen.getByRole('button', { name: 'a' })); // an OSK key appends to the focused field
    expect((screen.getByTestId('login-email') as HTMLInputElement).value).toBe('a');
  });

  it('does NOT open the on-screen keyboard on MOUSE focus', () => {
    renderLogin(() => {}, 'mouse');
    fireEvent.focus(screen.getByTestId('login-email'));
    expect(screen.queryByRole('button', { name: 'a' })).toBeNull();
  });
});
