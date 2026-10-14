import { controllerCode, initNavigation } from './navigation';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { setFocus, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import type { NavIntent } from '@shared/types';
import { Library } from '../screens/Library';
import { useInput } from './useInput';
import { navTrace } from './navTrace';

initNavigation();

const entries = [
  { id: 'netflix', name: 'Netflix', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
  { id: 'spotify', name: 'Spotify', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
];

const focusedTile = () => document.querySelector('.is-focused[data-focusable="true"]');

/** The app's input funnel (useInput) mounted beside a real screen, with the preload API stubbed
 *  so a test can inject an evdev-delivered intent the way main does on a Steam Machine. */
function Harness() {
  useInput(() => {}, () => {});
  return null;
}

let emitIntent: ((i: NavIntent) => void) | undefined;

beforeEach(() => {
  Object.defineProperty(navigator, 'getGamepads', { value: vi.fn(() => []), configurable: true, writable: true });
  (window as unknown as { loadkit: unknown }).loadkit = {
    onGamepadIntent: (cb: (i: NavIntent) => void) => { emitIntent = cb; return () => { emitIntent = undefined; }; },
    getGamepadReaderStats: () => Promise.resolve({ devices: 0, eventsRead: 0, intentsEmitted: 0 }),
  };
});
afterEach(() => {
  delete (window as unknown as { loadkit?: unknown }).loadkit;
});

describe('focus recovery through the real Norigin focus graph', () => {
  it('a direction press with nothing selected brings the selector back instead of being swallowed', async () => {
    render(<><Library browse="apps" entries={entries} onOpen={() => {}} /><Harness /></>);
    await waitFor(() => expect(focusedTile()).toBeTruthy());
    const recoveriesBefore = navTrace.focusState().recoveries;

    // Reproduce the lost state the way the library itself can produce it: Norigin's own
    // setFocus accepts a key no component owns (getNextFocusKey's "security check" echoes it
    // back), blurs the tile, and from then on smartNavigate has no origin — every arrow press
    // is aborted. This is the measured on-device symptom, not a contrived one.
    setFocus('no-such-component');
    await waitFor(() => expect(focusedTile()).toBeNull());
    expect(getCurrentFocusKey()).toBe('no-such-component');

    // The ghost-key state itself is recoverable through Norigin's forced-focus path (next
    // test); what this asserts on top is that the net saw it and RECORDED it — the `recover`
    // entry is the on-device evidence, and it is the net (not Norigin) that handles the other
    // lost state, focus sitting on an invisible container (unit-tested in navTrace.test.ts).
    emitIntent!('right');
    await waitFor(() => expect(focusedTile()).toBeTruthy());
    expect(navTrace.focusState().recoveries).toBe(recoveriesBefore + 1);
    const recover = navTrace.list().filter((e) => e.kind === 'recover').pop();
    expect(recover).toMatchObject({ intent: 'right', focusBefore: 'no-such-component', ringBefore: false });
  });

  it('a tagged controller arrow recovers too: every screen root is forceFocus, which is what gives the ROOT_FOCUS_KEY fallback somewhere to land', async () => {
    render(<Library browse="apps" entries={entries} onOpen={() => {}} />);
    await waitFor(() => expect(focusedTile()).toBeTruthy());
    setFocus('no-such-component');
    await waitFor(() => expect(focusedTile()).toBeNull());

    // No useInput here — this is Norigin's own keydown path. With no current component,
    // smartNavigate takes getForcedFocusKey(); before the roots were flagged forceFocus that
    // returned nothing and the press was aborted (mutation-checked: drop `forceFocus: true`
    // from Library.tsx and this fails).
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: controllerCode('ArrowRight'), bubbles: true }));
    await waitFor(() => expect(focusedTile()).toBeTruthy());
  });

  it('a confirm press with nothing selected does NOT activate anything', async () => {
    const onOpen = vi.fn();
    render(<><Library browse="apps" entries={entries} onOpen={onOpen} /><Harness /></>);
    await waitFor(() => expect(focusedTile()).toBeTruthy());
    setFocus('no-such-component');
    await waitFor(() => expect(focusedTile()).toBeNull());

    emitIntent!('confirm');
    await new Promise((r) => setTimeout(r, 50));
    expect(onOpen).not.toHaveBeenCalled();
    expect(focusedTile()).toBeNull();
  });
});
