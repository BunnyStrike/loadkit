import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { Provider, createStore } from 'jotai';
import { getCurrentFocusKey, init } from '@noriginmedia/norigin-spatial-navigation';
import { Home } from './Home';

init({ debug: false, visualDebug: false });

const apps = [{ id: 'netflix', name: 'Netflix', url: 'x', category: 'Entertainment', art: {} }];
const key = (k: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

describe('Home D-pad navigation (real Norigin focus graph)', () => {
  it('reaches All apps from the apps preview, and A opens the Apps tab', async () => {
    const onOpenApps = vi.fn();
    render(<Provider store={createStore()}>
      <Home entries={apps} recent={[{ slug: 'netflix', at: '2026-09-20' }]} favorites={[]} onOpen={() => {}} onOpenApps={onOpenApps} />
    </Provider>);
    await waitFor(() => expect(document.querySelector('.is-focused')?.textContent).toContain('Netflix'));
    // All apps sits in the shelf header, above the tiles. (jsdom has no layout, so this proves
    // the button is registered, reachable and parented to Home, not the exact geometry.)
    key('ArrowUp');
    await waitFor(() => expect(getCurrentFocusKey()).toBe('home::all-apps'));
    expect(screen.getByRole('button', { name: 'All apps' }).className).toContain('is-focused');
    key('Enter');
    await waitFor(() => expect(onOpenApps).toHaveBeenCalledOnce());
  });
});
