import { fireEvent, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { beforeEach, expect, it, vi } from 'vitest';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { modPlayNoticeAtom } from '../lib/modPlay';
import { ModPlayNotice } from './ModPlayNotice';

vi.mock('@noriginmedia/norigin-spatial-navigation', () => ({
  useFocusable: () => ({ ref: { current: null }, focused: false, focusKey: 'test' }),
  setFocus: vi.fn(),
}));
vi.mock('../lib/useFocusScroll', () => ({ useFocusScroll: () => vi.fn() }));
vi.mock('../lib/useHoverFocus', () => ({ useHoverFocus: () => vi.fn() }));
beforeEach(() => vi.mocked(setFocus).mockClear());

it('shows nothing until there is something to say', () => {
  const { container } = render(<Provider store={createStore()}><ModPlayNotice onDismissed={vi.fn()} /></Provider>);
  expect(container).toBeEmptyDOMElement();
});

it('says it as a status, puts the controller on Dismiss, and clears when dismissed', () => {
  const store = createStore();
  store.set(modPlayNoticeAtom, "That mod isn't installed on this device.");
  const onDismissed = vi.fn();
  render(<Provider store={store}><ModPlayNotice onDismissed={onDismissed} /></Provider>);
  expect(screen.getByRole('status')).toHaveTextContent("That mod isn't installed on this device.");
  expect(setFocus).toHaveBeenCalledWith('mod-play-notice-dismiss');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(store.get(modPlayNoticeAtom)).toBe('');
  expect(onDismissed).toHaveBeenCalledOnce();
  expect(screen.queryByRole('status')).toBeNull();
});
