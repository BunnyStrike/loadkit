import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { TipPanel } from './TipPanel';
import { TIP_SENDS } from '@shared/submission';

// Every useFocusable call in this tree needs SpatialNavigation initialized first - same
// requirement as RecipeView.test.tsx/UsageReport.test.tsx, must run before any render() below.
init({ debug: false, visualDebug: false });

const entry = { installed: { store: 'steam', appId: '47780', installDir: '/home/deck/games/ds2' }, game: { slug: 'dead-space-2', name: 'Dead Space 2' } } as never;
const ctx = { appVersion: '0.1.37', platform: 'linux', deviceClass: 'steam-machine', launcher: 'steam', presentation: 'desktop' };

function stubBridge(send = vi.fn(async () => ({ ok: true }))) {
  (window as never as Record<string, unknown>).loadkit = { submission: { context: async () => ctx, send } };
  return send;
}

describe('TipPanel (pointer mode)', () => {
  it('shows every disclosed field before anything is sent', async () => {
    stubBridge();
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    for (const line of TIP_SENDS) expect(await screen.findByText(new RegExp(line.slice(0, 20), 'i'))).toBeTruthy();
  });

  it('shows the real context values, not a generic promise', async () => {
    stubBridge();
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    expect(await screen.findByText(/steam-machine/)).toBeTruthy();
    expect(await screen.findByText(/0\.1\.37/)).toBeTruthy();
  });

  it('never displays the install directory', async () => {
    stubBridge();
    const { container } = render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    await screen.findByText(/steam-machine/);
    expect(container.textContent).not.toContain('/home/deck');
  });

  it('will not send an empty tip', async () => {
    const send = stubBridge();
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /send/i }));
    expect(send).not.toHaveBeenCalled();
  });

  it('tells the user to wait when rate limited', async () => {
    stubBridge(vi.fn(async () => ({ ok: false, error: 'rate-limited' })));
    render(<TipPanel entry={entry} mode="desktop" onClose={() => {}} />);
    fireEvent.change(await screen.findByRole('textbox', { name: /what happened/i }), { target: { value: 'Disable esync.' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByText(/already sent a few/i)).toBeTruthy());
  });
});
