import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { nodelessFocusableKeys } from '../input/navTrace';
import type { GuideEntry, GuidesResult } from '@shared/types';
import { Guides, staleLabel } from './Guides';

init({ debug: false, visualDebug: false });

const guide = (over: Partial<GuideEntry> = {}): GuideEntry => ({
  slug: 'proton', title: 'Proton on the Deck', summary: 'Pick a version that works.',
  body: '# Step 1\nOpen Steam.\n\n- pick Proton\n- restart', ...over,
});

const load = (r: GuidesResult) => () => Promise.resolve(r);

beforeEach(() => { (window as never as { loadkit?: unknown }).loadkit = undefined; });

describe('Guides', () => {
  it('returns directly to the originating game from the top of an open guide', async () => {
    const onBack = vi.fn();
    render(<Guides onBack={onBack} gameSlug="diablo-iv" backLabel="Back to Diablo IV"
      load={load({ guides: [guide({ gameSlug: 'diablo-iv' })], source: 'live' })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    const back = screen.getByRole('button', { name: 'Back to Diablo IV' });
    expect(back.compareDocumentPosition(screen.getByRole('heading', { name: 'Step 1' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(back).toHaveClass('is-focused'));
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('filters game guides using the catalog slug, not the Payload numeric id', async () => {
    render(<Guides onBack={vi.fn()} gameSlug="diablo-iv" load={load({ guides: [
      guide({ gameId: '4', gameSlug: 'diablo-iv' }),
      guide({ slug: 'other', title: 'Other game', gameId: '5', gameSlug: 'other' }),
      guide({ slug: 'general', title: 'General guide' }),
    ], source: 'live' })} />);
    expect(await screen.findByText('Proton on the Deck')).toBeInTheDocument();
    expect(screen.queryByText('Other game')).not.toBeInTheDocument();
    expect(screen.queryByText('General guide')).not.toBeInTheDocument();
  });

  it('uses Escape to leave an open game guide without propagating another Back', async () => {
    const onBack = vi.fn();
    const outerBack = vi.fn();
    render(<Guides onBack={onBack} gameSlug="diablo-iv" backLabel="Back to Diablo IV"
      load={load({ guides: [guide({ gameSlug: 'diablo-iv' })], source: 'live' })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    window.addEventListener('keydown', outerBack);
    fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', outerBack);
    expect(onBack).toHaveBeenCalledOnce();
    expect(outerBack).not.toHaveBeenCalled();
  });

  it('uses Escape to return a general guide to its list before leaving the screen', async () => {
    const onBack = vi.fn();
    render(<Guides onBack={onBack} load={load({ guides: [guide()], source: 'live' })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText('Step 1')).not.toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('lists published guides with their summaries', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    expect(await screen.findByText('Proton on the Deck')).toBeInTheDocument();
    expect(screen.getByText('Pick a version that works.')).toBeInTheDocument();
  });

  it('opens a guide and renders its markdown as real structure', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    expect(await screen.findByText('Step 1')).toBeInTheDocument();
    expect(screen.getByText('Open Steam.')).toBeInTheDocument();
    expect(screen.getByText('pick Proton')).toBeInTheDocument();
  });

  it('goes back to the list from an open guide', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    fireEvent.click(screen.getByText('Back to guides'));
    await waitFor(() => expect(screen.getByText('Pick a version that works.')).toBeInTheDocument());
  });

  // THE DISTINCTION LOAD-62 CALLS OUT. "We could not reach the server and have nothing saved"
  // must never render as "there are no guides" — that silently tells the user the operator has
  // published nothing, which is a different fact with a different fix.
  it('says it could not reach Loadkit, NOT that there are no guides', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [], source: 'unavailable' })} />);
    expect(await screen.findByTestId('guides-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('guides-empty')).toBeNull();
  });

  it('says there are none published when the feed genuinely answered with none', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [], source: 'live', fetchedAt: 1 })} />);
    expect(await screen.findByTestId('guides-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('guides-unavailable')).toBeNull();
  });

  it('shows cached guides and says when they were saved', async () => {
    const now = 1_000_000_000;
    render(<Guides onBack={vi.fn()} now={() => now}
      load={load({ guides: [guide()], source: 'cache', fetchedAt: now - 3 * 3600_000 })} />);
    expect(await screen.findByTestId('guides-stale')).toHaveTextContent('3 hours ago');
    // ...and the guides are still there. Offline must not blank the list.
    expect(screen.getByText('Proton on the Deck')).toBeInTheDocument();
  });

  it('does not claim staleness on a live fetch', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    await screen.findByText('Proton on the Deck');
    expect(screen.queryByTestId('guides-stale')).toBeNull();
  });

  it('reports a broken guide by SLUG, which is what makes the report actionable', async () => {
    const send = vi.fn(async () => ({ ok: true as const }));
    (window as never as { loadkit: unknown }).loadkit = {
      submission: { context: async () => null, send },
    };
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    fireEvent.click(screen.getByText('This guide is broken'));

    await waitFor(() => expect(send).toHaveBeenCalled());
    const [draft] = send.mock.calls[0] as unknown as [{ kind: string; body: string }];
    expect(draft.kind).toBe('guide-broken');
    expect(draft.body).toContain('proton');
    expect(await screen.findByTestId('guides-report-result')).toHaveTextContent(/flagged for review/i);
  });

  // A report that silently fails is worse than no report button: the user believes they told
  // someone. LOAD-62 says it must "not be silently dropped".
  it('tells the user when a report could not be sent', async () => {
    (window as never as { loadkit: unknown }).loadkit = {
      submission: { context: async () => null, send: async () => ({ ok: false, error: 'network' }) },
    };
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    fireEvent.click(screen.getByText('This guide is broken'));
    expect(await screen.findByTestId('guides-report-result')).toHaveTextContent(/could not send/i);
  });

  it('says so rather than throwing when the build has no submission bridge', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    fireEvent.click(screen.getByText('This guide is broken'));
    expect(await screen.findByTestId('guides-report-result')).toHaveTextContent(/not available/i);
  });

  it('survives the loader rejecting, rather than spinning forever', async () => {
    render(<Guides onBack={vi.fn()} load={() => Promise.reject(new Error('ipc gone'))} />);
    expect(await screen.findByTestId('guides-unavailable')).toBeInTheDocument();
  });

  // The defect class this app has shipped repeatedly: a hook whose element is not rendered.
  it('leaves no node-less focusable behind after opening and closing a guide', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    fireEvent.click(await screen.findByText('Proton on the Deck'));
    fireEvent.click(screen.getByText('Back to guides'));
    await waitFor(() => expect(screen.getByText('Pick a version that works.')).toBeInTheDocument());
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('draws a selector on mount rather than leaving focus on the container', async () => {
    render(<Guides onBack={vi.fn()} load={load({ guides: [guide()], source: 'live', fetchedAt: 1 })} />);
    await screen.findByText('Proton on the Deck');
    await waitFor(() => expect(document.querySelector('.is-focused')).not.toBeNull());
  });
});

describe('staleLabel', () => {
  const now = 1_000_000_000;
  it('reads naturally at every scale', () => {
    expect(staleLabel(now, now)).toBe('just now');
    expect(staleLabel(now - 60_000, now)).toBe('1 minute ago');
    expect(staleLabel(now - 5 * 60_000, now)).toBe('5 minutes ago');
    expect(staleLabel(now - 3600_000, now)).toBe('1 hour ago');
    expect(staleLabel(now - 26 * 3600_000, now)).toBe('1 day ago');
    expect(staleLabel(now - 72 * 3600_000, now)).toBe('3 days ago');
  });
});
