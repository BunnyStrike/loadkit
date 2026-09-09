import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { TipPanel } from './TipPanel';
import { TIP_SENDS } from '@shared/submission';

// Every useFocusable call in this tree needs SpatialNavigation initialized first - same
// requirement as RecipeView.test.tsx/UsageReport.test.tsx, must run before any render() below.
init({ debug: false, visualDebug: false });

// `game.id` IS the catalog slug - GameEntry has no `slug` field (see bench-types.ts's
// BenchmarkTarget.gameSlug comment). The earlier fixture carried `slug:` behind `as never`, so
// gameSlug would have passed whichever field the component read; the tests below assert it.
const entry = {
  installed: { store: 'steam', appId: '47780', name: 'Dead Space 2', installDir: '/home/deck/games/ds2' },
  game: { id: 'dead-space-2', name: 'Dead Space 2' },
} as never;
const epicEntry = {
  installed: { store: 'epic', appId: 'abc', name: 'Alan Wake', installDir: '/home/deck/games/aw' },
  game: { id: 'alan-wake', name: 'Alan Wake' },
} as never;

const ctx = (over: Record<string, string> = {}) => ({
  appVersion: '0.1.37', platform: 'linux', deviceClass: 'steam-machine',
  launcher: 'steam', presentation: 'desktop', ...over,
});

function stubBridge(send: unknown = vi.fn(async () => ({ ok: true })), context?: unknown) {
  const ctxFn = context ?? vi.fn(async (launcher: string | null) => ctx({ launcher: launcher ?? 'unknown' }));
  (window as never as Record<string, unknown>).loadkit = { submission: { context: ctxFn, send } };
  return { send: send as ReturnType<typeof vi.fn>, context: ctxFn as ReturnType<typeof vi.fn> };
}

const typeBody = async (text = 'Disable esync.') => {
  fireEvent.change(await screen.findByRole('textbox', { name: /what happened/i }), { target: { value: text } });
};

describe('TipPanel (pointer mode)', () => {
  it('shows every disclosed field before anything is sent', async () => {
    stubBridge();
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    for (const line of TIP_SENDS) expect(await screen.findByText(new RegExp(line.slice(0, 20), 'i'))).toBeTruthy();
  });

  // All FIVE context fields, not four. The block exists so the claim and the payload are
  // visibly the same thing; TIP_SENDS promises window mode, and `presentation` is in the
  // payload, so leaving it off the screen is exactly the drift the block is there to prevent.
  it('shows the real context values, not a generic promise', async () => {
    stubBridge();
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    expect(await screen.findByText(/steam-machine/)).toBeTruthy();
    expect(await screen.findByText(/0\.1\.37/)).toBeTruthy();
    expect(await screen.findByText(/linux/)).toBeTruthy();
    expect(await screen.findByText(/installed via steam/)).toBeTruthy();
    expect(await screen.findByText(/desktop window mode/)).toBeTruthy();
  });

  // `launcher` is PER-GAME. An earlier version wired it to how LOADKIT was launched, which made
  // every non-Linux tip say 'desktop' (not a launcher) and every Epic tip from a Steam-launched
  // Loadkit say 'steam'. Both pass the server's SLUG_RE, so nothing would ever have caught it.
  it('names the launcher THIS GAME came from, on screen and in the draft', async () => {
    const { send, context } = stubBridge();
    render(<TipPanel entry={epicEntry} mode="desktop" onClose={() => {}} />);
    await waitFor(() => expect(context).toHaveBeenCalledWith('epic'));
    expect(await screen.findByText(/installed via epic/)).toBeTruthy();
    await typeBody();
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send).toHaveBeenCalledWith(expect.anything(), 'epic');
  });

  // The brief's requirement was "never render NOR ENTER A DRAFT" - the screen check alone would
  // pass on a component that quietly shipped the path to a permanent operator table.
  it('never displays the install directory, and never puts it in the draft', async () => {
    const { send } = stubBridge();
    const { container } = render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    await screen.findByText(/steam-machine/);
    expect(container.textContent).not.toContain('/home/deck');
    await typeBody();
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    const draft = send.mock.calls[0][0];
    expect(draft).toEqual(expect.objectContaining({ gameName: 'Dead Space 2', gameSlug: 'dead-space-2' }));
    expect(JSON.stringify(draft)).not.toContain('/home/deck');
  });

  it('will not send an empty tip', async () => {
    const { send } = stubBridge();
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /send/i }));
    expect(send).not.toHaveBeenCalled();
  });

  it('tells the user to wait when rate limited', async () => {
    const { send } = stubBridge(vi.fn(async () => ({ ok: false, error: 'rate-limited' })));
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    await typeBody();
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByText(/already sent a few/i)).toBeTruthy());
    expect(send).toHaveBeenCalledOnce();
  });

  // The reporter never throws, but ipcRenderer.invoke REJECTS when no handler is registered
  // (main registers these inside whenReady, after telemetry). Without a catch the panel sat in
  // 'sending' forever with Send disabled and nothing on screen: the typed prose was gone.
  it('recovers when the bridge itself rejects, instead of stranding the panel in sending', async () => {
    stubBridge(vi.fn(async () => { throw new Error('No handler registered'); }));
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    await typeBody();
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByText(/check your connection/i)).toBeTruthy());
    expect((screen.getByRole('button', { name: /send/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('renders even when the context call rejects', async () => {
    stubBridge(vi.fn(async () => ({ ok: true })), vi.fn(async () => { throw new Error('No handler registered'); }));
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    expect(await screen.findByRole('button', { name: /send/i })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/From this machine/)).toBeNull());
  });

  // A refusal and a network failure are not the same event: retrying one unchanged works, and
  // retrying the other never will. One "try again" for both is a permanent dead end.
  it('distinguishes a refusal from a network failure', async () => {
    stubBridge(vi.fn(async () => ({ ok: false, error: 'refused' })));
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    await typeBody();
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByText(/sending it again will not help/i)).toBeTruthy());
    expect(screen.queryByText(/check your connection/i)).toBeNull();
  });

  describe('inputs the server would refuse whole', () => {
    it('caps the body at the length the catalog accepts', async () => {
      stubBridge();
      render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
      const box = await screen.findByRole('textbox', { name: /what happened/i });
      expect(box.getAttribute('maxlength')).toBe('4000');
    });

    it('blocks a link with no scheme and says what to change, before anything is sent', async () => {
      const { send } = stubBridge();
      render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
      await typeBody();
      fireEvent.change(screen.getByRole('textbox', { name: /links/i }), { target: { value: 'reddit.com/r/deadspace' } });
      expect(screen.getByText(/whole tip is refused/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /send/i }));
      expect(send).not.toHaveBeenCalled();
    });

    it('accepts a proper https link', async () => {
      const { send } = stubBridge();
      render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
      await typeBody();
      fireEvent.change(screen.getByRole('textbox', { name: /links/i }), { target: { value: 'https://reddit.com/r/deadspace' } });
      fireEvent.click(screen.getByRole('button', { name: /send/i }));
      await waitFor(() => expect(send).toHaveBeenCalled());
      expect(send.mock.calls[0][0].links).toEqual(['https://reddit.com/r/deadspace']);
    });

    it('caps the link count at three', async () => {
      const { send } = stubBridge();
      render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
      await typeBody();
      fireEvent.change(screen.getByRole('textbox', { name: /links/i }),
        { target: { value: ['a', 'b', 'c', 'd'].map((s) => `https://example.com/${s}`).join('\n') } });
      expect(screen.getByText(/Up to 3 links/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /send/i }));
      expect(send).not.toHaveBeenCalled();
    });

    it('blocks an email the server would refuse the whole tip over', async () => {
      const { send } = stubBridge();
      render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
      await typeBody();
      fireEvent.change(screen.getByRole('textbox', { name: /your email/i }), { target: { value: 'not an address' } });
      expect(screen.getByText(/does not look like an email/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /send/i }));
      expect(send).not.toHaveBeenCalled();
    });
  });

  // A panel that opens with nothing focused is a dead D-pad, and a terminal state with no root
  // is a dead end with no way back - the exact failure GameDetails' own header comment records
  // from the Steam Machine.
  describe('focus', () => {
    const focusedEl = () => document.querySelector('.is-focused');

    it('focuses a control on mount', async () => {
      stubBridge();
      render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
      await waitFor(() => expect(focusedEl()).toBeTruthy());
    });

    it('focuses Done once the tip is sent, so the controller is not stranded', async () => {
      stubBridge();
      render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
      await typeBody();
      fireEvent.click(screen.getByRole('button', { name: /send/i }));
      await screen.findByText(/Someone reads every one/i);
      await waitFor(() => expect(focusedEl()?.textContent).toBe('Done'));
    });
  });
});

// `context.presentation` is the resolved, authoritative signal (set in main from its own
// resolveWindowMode(...).fullscreen), NOT the `mode` prop. App.tsx renders <GameDetails> with no
// `mode` prop at all today, so `mode` is hard-coded 'desktop' for every real caller - a branch on
// the prop alone would make the whole QR handoff dead code on the one device it exists for. Every
// test below stubs a context whose `presentation` is 'big-picture', and the first proves the
// point directly by passing mode="desktop" alongside it.
describe('TipPanel (big picture)', () => {
  const bigPictureCtx = (over: Record<string, string> = {}) =>
    ({ appVersion: '0.1.37', platform: 'linux', deviceClass: 'steam-machine', launcher: 'steam', presentation: 'big-picture', ...over });

  it('branches on context.presentation, not the mode prop passed in', async () => {
    stubBridge(undefined, vi.fn(async () => bigPictureCtx()));
    // mode="desktop" - exactly what every real caller passes today. If the branch read `mode`
    // instead of `context.presentation`, this would render the pointer form, not the QR.
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    expect(await screen.findByRole('img', { name: /tip/i })).toBeTruthy();
  });

  it('shows a QR and the readable URL, and no text inputs', async () => {
    stubBridge(undefined, vi.fn(async () => bigPictureCtx()));
    render(<TipPanel entry={entry} mode="big-picture" onClose={() => {}} />);
    expect(await screen.findByRole('img', { name: /tip/i })).toBeTruthy();
    expect(screen.getByText(/getloadkit\.com\/tip\//)).toBeTruthy();
    // The whole point of the handoff: the virtual keyboard cannot carry a paragraph.
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  });

  it('shows the URL in full so it can be typed if the QR will not scan', async () => {
    stubBridge(undefined, vi.fn(async () => bigPictureCtx()));
    render(<TipPanel entry={entry} mode="big-picture" onClose={() => {}} />);
    const shown = (await screen.findByTestId('tip-handoff-url')).textContent ?? '';
    expect(new URL(shown).searchParams.get('game')).toBe('dead-space-2');
  });

  it('never puts the install directory in the handoff URL', async () => {
    stubBridge(undefined, vi.fn(async () => bigPictureCtx()));
    render(<TipPanel entry={entry} mode="big-picture" onClose={() => {}} />);
    const shown = (await screen.findByTestId('tip-handoff-url')).textContent ?? '';
    expect(shown).not.toContain('home');
  });

  // Replaces a prior version of this test that passed mode="big-picture" - a value NO production
  // path ever passes (App.tsx renders <GameDetails> with no `mode` prop at all, so it is
  // hard-coded 'desktop' for every real caller). That version asserted the QR branch rendered
  // immediately from the `mode` fallback while context was in flight, which is exactly the bug
  // this fix removes: on a real device the null-context window used to render the POINTER form
  // (mode="desktop" is real, mode="big-picture" is not), textareas and all, focus SEND_KEY, and
  // then rip focus out from under a controller user the instant context resolved a moment later.
  // This test uses the real production `mode` value and asserts neither branch flashes.
  it('shows neither branch while context is still in flight, so the pointer form never flashes', async () => {
    stubBridge(undefined, vi.fn(() => new Promise(() => { /* never resolves in this test */ })));
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    expect(screen.getByText('One moment.')).toBeTruthy();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
    // Not the QR branch either - the URL/QR payload needs a resolved context.
    expect(screen.queryByTestId('tip-handoff-url')).toBeNull();
  });

  // A controller user must never be trapped, including during this brief resolving window - the
  // whole point of giving the neutral state its own registered root and mount focus (see
  // TipResolving's doc comment), rather than a bare, unfocusable placeholder.
  it('gives the resolving state a focusable escape, so a controller user is never trapped', async () => {
    const onClose = vi.fn();
    stubBridge(undefined, vi.fn(() => new Promise(() => { /* never resolves in this test */ })));
    render(<TipPanel entry={entry} mode="desktop" onClose={onClose} />);
    await waitFor(() => expect(document.querySelector('.is-focused')?.textContent).toBe('Close'));
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  // A screen a controller user cannot escape is worse than no screen - same reasoning as the
  // pointer-mode focus tests above, applied to the one control this screen has.
  it('focuses Close on mount, so the controller is not stranded on a form-only screen', async () => {
    stubBridge(undefined, vi.fn(async () => bigPictureCtx()));
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    await screen.findByTestId('tip-handoff-url');
    await waitFor(() => expect(document.querySelector('.is-focused')?.textContent).toBe('Close'));
  });
});

// THE NODE-LESS FOCUSABLE. `contextSettled` starts false, so the FIRST commit is always the
// resolving state. While that state was a sibling component with its own root, this panel's own
// root `ref` attached to no element on that commit: Norigin registered the focusable with
// `node: null`, warned at runtime ("Component added without a node reference... may cause lost
// focus"), and its repair effect only re-runs when its own dependencies change - every one of
// them is stable at this call site, so the root kept a null node for the rest of its life. That
// root is the panel's `isFocusBoundary`, which is exactly what a null node breaks.
//
// This app has NO lint script and no eslint config, so nothing automated checks refs or hooks
// here. These tests are the check.
describe('TipPanel root element', () => {
  it('renders a root element on the very first commit, before context settles', () => {
    stubBridge(undefined, vi.fn(() => new Promise(() => { /* never resolves */ })));
    const { container } = render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    // Not "something rendered": an actual element for the root ref to attach to, holding the
    // resolving state's own content.
    const root = container.firstElementChild as HTMLElement | null;
    expect(root).not.toBeNull();
    expect(root?.tagName).toBe('DIV');
    expect(root?.textContent).toContain('One moment.');
  });

  // The stronger claim, and the one that makes the ref stable: the element the resolving state
  // rendered into is the SAME element the real branch renders into. If the two states returned
  // separate roots, this node would be replaced and the ref would go null and back again.
  it('keeps the SAME root element when context resolves into the form', async () => {
    let settle: (c: unknown) => void = () => {};
    stubBridge(undefined, vi.fn(() => new Promise((res) => { settle = res; })));
    const { container } = render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    const rootWhileResolving = container.firstElementChild;
    expect(rootWhileResolving?.textContent).toContain('One moment.');

    settle(ctx());
    const box = await screen.findByRole('textbox', { name: /what happened/i });

    expect(container.firstElementChild).toBe(rootWhileResolving);
    expect(rootWhileResolving?.contains(box)).toBe(true);
    expect(rootWhileResolving?.textContent).not.toContain('One moment.');
  });

  it('keeps the SAME root element when context resolves into the QR handoff', async () => {
    let settle: (c: unknown) => void = () => {};
    stubBridge(undefined, vi.fn(() => new Promise((res) => { settle = res; })));
    const { container } = render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    const rootWhileResolving = container.firstElementChild;

    settle(ctx({ presentation: 'big-picture' }));
    const url = await screen.findByTestId('tip-handoff-url');

    expect(container.firstElementChild).toBe(rootWhileResolving);
    expect(rootWhileResolving?.contains(url)).toBe(true);
  });

  // NO "does not warn" TEST HERE ON PURPOSE. The three assertions above pin the structure
  // itself (the root's ref attaches on the first commit) rather than waiting for Norigin's
  // symptom - a console.warn when the node is missing. Norigin's -core package does warn at
  // runtime, so a warning-based test would work but is weaker than verifying the fix directly.
  // Worth recording: @noriginmedia/norigin-spatial-navigation is a 127-byte re-export shim
  // forwarding to -core and -react, so grepping it returns nothing - a false-negative trap.
  // Anyone checking this library's behavior must search -core or -react.
});

// A missing preload makes `window.loadkit.submission.context(...)` throw SYNCHRONOUSLY, inside
// the effect, where the `.catch` cannot see it. The bridge is not injected into every window and
// a preload load failure leaves it undefined; the sibling calls two files over already use
// `window.loadkit?.`.
describe('TipPanel with no preload bridge', () => {
  it('settles and renders the form instead of throwing or hanging on "One moment."', async () => {
    delete (window as never as Record<string, unknown>).loadkit;
    expect(() => render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />)).not.toThrow();
    // Settled, so the panel reaches a real branch rather than sitting on the neutral state
    // forever with the tip unwritable.
    expect(await screen.findByRole('button', { name: /send/i })).toBeTruthy();
    // No context resolved, so no fabricated disclosure values.
    expect(screen.queryByText(/From this machine/)).toBeNull();
  });

  it('reports a failure instead of stranding the panel when Send is pressed with no bridge', async () => {
    delete (window as never as Record<string, unknown>).loadkit;
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    await typeBody();
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByText(/check your connection/i)).toBeTruthy());
  });
});
