import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { modalityAtom } from '../input/inputMode';
import { ButtonHintBar } from './ButtonHintBar';

function renderWith(modality: 'gamepad' | 'keyboard' | 'mouse' | 'touch') {
  const store = createStore();
  store.set(modalityAtom, modality);
  render(
    <Provider store={store}>
      <ButtonHintBar family="xbox" hints={{ confirm: 'Select', back: 'Back', altAction: 'Menu' }} />
    </Provider>,
  );
}

describe('ButtonHintBar', () => {
  it('renders the caller-provided confirm, back, and altAction hints for gamepad input', () => {
    renderWith('gamepad');
    expect(screen.getByText('Select')).toBeInTheDocument();
    expect(screen.getByText('Back')).toBeInTheDocument();
    expect(screen.getByText('Menu')).toBeInTheDocument();
  });

  it('does not show controller hints for keyboard input', () => {
    renderWith('keyboard');
    expect(screen.queryByText('Select')).not.toBeInTheDocument();
  });

  it('renders nothing for mouse input', () => {
    renderWith('mouse');
    expect(screen.queryByText('Select')).not.toBeInTheDocument();
  });

  it('renders nothing for touch input', () => {
    renderWith('touch');
    expect(screen.queryByText('Select')).not.toBeInTheDocument();
  });

  it('shows RS Scroll when the current viewport overflows', () => {
    const viewport = document.createElement('main');
    viewport.dataset.scrollViewport = '';
    Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 800 } });
    document.body.appendChild(viewport);
    renderWith('gamepad');
    expect(screen.getByText('RS')).toBeInTheDocument();
    expect(screen.getByText('Scroll')).toBeInTheDocument();
    viewport.remove();
  });

  it('shows Search and Settings with family glyphs only when given', () => {
    const store = createStore();
    store.set(modalityAtom, 'gamepad');
    render(
      <Provider store={store}>
        <ButtonHintBar family="playstation"
          hints={{ confirm: 'Select', back: 'Back', north: 'Search', start: 'Settings' }} />
      </Provider>,
    );
    expect(screen.getByText('△')).toBeInTheDocument();
    expect(screen.getByText('☰')).toBeInTheDocument();
    expect(screen.getByText('Search')).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();
  });

  it('omits Search and the X hint where they do nothing', () => {
    const store = createStore();
    store.set(modalityAtom, 'gamepad');
    render(
      <Provider store={store}>
        <ButtonHintBar family="xbox" hints={{ confirm: 'Select', back: 'Back', start: 'Settings' }} />
      </Provider>,
    );
    expect(screen.queryByText('Search')).toBeNull();
    expect(screen.queryByText('X')).toBeNull();
  });
});
