import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init, useFocusable, setFocus, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { FocusButton } from './FocusButton';
import { FocusProvider } from '../lib/FocusProvider';

init({ debug: false, visualDebug: false });

// Same pattern as FocusableTile.test: a container that focuses itself on mount so the child
// receives a real Norigin focus event under jsdom.
function FocusHost({ children }: { children: ReactNode }) {
  const { ref, focusKey } = useFocusable({ focusKey: 'fb-host', trackChildren: true, saveLastFocusedChild: true });
  useEffect(() => { setFocus('fb-host'); }, []);
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref}>{children}</div>
    </FocusProvider>
  );
}

describe('FocusButton', () => {
  it('renders children in a type=button with the test id', () => {
    render(<FocusButton onPress={() => {}} testId="go">Go</FocusButton>);
    const b = screen.getByTestId('go');
    expect(b.tagName).toBe('BUTTON');
    expect(b.getAttribute('type')).toBe('button');
    expect(b.textContent).toBe('Go');
  });

  it('shows the focus ring and presses on Enter when Norigin-focused', async () => {
    const onPress = vi.fn();
    render(<FocusHost><FocusButton onPress={onPress} testId="go">Go</FocusButton></FocusHost>);
    const b = screen.getByTestId('go');
    await waitFor(() => expect(b.className).toContain('is-focused'));
    expect(b.className).toContain('focus-ring');
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('presses on click, but not for type=submit', () => {
    const onPress = vi.fn();
    const { rerender } = render(<FocusButton onPress={onPress} testId="go">Go</FocusButton>);
    fireEvent.click(screen.getByTestId('go'));
    expect(onPress).toHaveBeenCalledTimes(1);
    rerender(<FocusButton onPress={onPress} testId="go" type="submit">Go</FocusButton>);
    fireEvent.click(screen.getByTestId('go'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('primary variant references --rig-accent', () => {
    render(<FocusButton onPress={() => {}} testId="go" variant="primary">Go</FocusButton>);
    expect(screen.getByTestId('go').className).toContain('--rig-accent');
  });

  it('disabled is not pressable by Enter', async () => {
    const onPress = vi.fn();
    render(<FocusHost><FocusButton onPress={onPress} testId="go" disabled>Go</FocusButton></FocusHost>);
    const b = screen.getByTestId('go');
    expect(b.hasAttribute('disabled')).toBe(true);
    await act(async () => {}); // let the host's mount-time focus settle
    // a disabled button is not focusable, so focus stays on the host rather than landing on it
    expect(getCurrentFocusKey()).toBe('fb-host');
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onPress).not.toHaveBeenCalled();
  });
});
