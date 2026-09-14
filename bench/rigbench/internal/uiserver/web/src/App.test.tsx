import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { App } from './App';
import runs from './api/fixtures/runs.json';

// App's hash-parsing branch for '#live' / '#live/<id>' is the one piece of
// screen-selection logic that is an if/startsWith rather than a plain TABS
// lookup, so it gets its own coverage here rather than relying on it being
// exercised incidentally by LiveRun's tests.
class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeEventSource.last = this; }
  close() { this.closed = true; }
}

beforeEach(() => {
  // LiveRun opens a real EventSource on mount; stub it so tests that land on
  // '#live/<id>' don't try to hit the network.
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.last = null;
  // The default tab (Results) fetches on mount too.
  vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(JSON.stringify(runs), { status: 200 })));
  window.location.hash = '';
});

afterEach(() => {
  window.location.hash = '';
});

describe('App', () => {
  it('renders an empty state on a bare #live with no run id, rather than a blank pane', async () => {
    window.location.hash = '#live';
    render(<App />);
    await screen.findByText(/No run selected/);
    // No EventSource should ever be opened for a run id that doesn't exist -
    // that would be another needless ssh + cat waiting to happen.
    expect(FakeEventSource.last).toBeNull();
  });

  it('mounts LiveRun with the run id parsed out of #live/<id>', async () => {
    window.location.hash = '#live/abc-123';
    render(<App />);
    await waitFor(() =>
      expect(FakeEventSource.last?.url).toBe('/api/runs/abc-123/events'));
  });

  it('falls back to the default tab on an unrecognized hash', async () => {
    window.location.hash = '#not-a-real-tab';
    render(<App />);
    // Falls through to the initial tab (results), which renders fetched runs.
    await waitFor(() => expect(screen.getByTestId(`run-${runs[0].run_id}`)).toBeInTheDocument());
    expect(FakeEventSource.last).toBeNull();
  });

  // `h in TABS` walked the prototype chain, so every one of these hashes
  // passed the "is this a known tab?" check even though TABS defines none of
  // them. TABS[tab] then handed React an Object / Object.prototype / a
  // built-in function to render as a component, which throws - and with no
  // ErrorBoundary anywhere (main.tsx renders <App/> directly) that blanked
  // the ENTIRE console, nav bar and all five tabs, from one mistyped or
  // hostile URL fragment. Table-driven because there are four of them and
  // they must ALL fall back, not just the famous one.
  for (const hash of ['constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
    it(`falls back to the default tab on #${hash} rather than crashing the console`, async () => {
      window.location.hash = `#${hash}`;
      render(<App />);
      // The nav bar proves the app rendered at all rather than the render
      // having thrown...
      await waitFor(() =>
        expect(screen.getByRole('link', { name: 'results' })).toBeInTheDocument());
      // ...and the default tab's own content proves it fell back to Results
      // rather than mounting whatever the prototype chain handed back.
      await waitFor(() => expect(screen.getByTestId(`run-${runs[0].run_id}`)).toBeInTheDocument());
      expect(FakeEventSource.last).toBeNull();
    });
  }

  it('survives a hash with a malformed percent-escape rather than blanking the whole console', async () => {
    // '%zz' is not a valid percent-escape triplet, so decodeURIComponent
    // throws URIError on it. There is no ErrorBoundary anywhere in the app
    // (main.tsx renders <App/> directly), so an uncaught throw inside the
    // hash-sync effect would take down the nav bar and every tab, not just
    // the live screen - this reproduces exactly that regression and asserts
    // the console keeps rendering.
    window.location.hash = '#live/50%zz';
    render(<App />);
    // The nav bar (present on every tab) proves the app rendered at all,
    // rather than the effect's throw having unmounted everything.
    await waitFor(() => expect(screen.getByRole('link', { name: 'results' })).toBeInTheDocument());
  });
});
