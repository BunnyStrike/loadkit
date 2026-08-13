import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { modalityAtom } from '../input/inputMode';
import { heroActionFocusAtom } from '../lib/heroFocus';
import { ButtonHintBar } from './ButtonHintBar';

function renderWith(heroAction: string | null) {
  const store = createStore();
  // Hidden entirely for mouse/touch (see ButtonHintBar's own early return) — 'gamepad' is what
  // actually shows the bar, same as when a hero action would realistically have focus.
  store.set(modalityAtom, 'gamepad');
  store.set(heroActionFocusAtom, heroAction);
  render(
    <Provider store={store}>
      <ButtonHintBar family="xbox" hints={{ confirm: 'Select', back: 'Back', altAction: 'Menu' }} />
    </Provider>,
  );
}

describe('ButtonHintBar', () => {
  it('shows the screen-default confirm hint when no hero action is focused', () => {
    renderWith(null);
    expect(screen.getByText('Select')).toBeInTheDocument();
    expect(screen.queryByText('Play')).not.toBeInTheDocument();
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
    expect(screen.queryByText('Details')).not.toBeInTheDocument();
  });

  it('reads "Play" for the confirm hint when the hero\'s primary action is focused on an installed entry', () => {
    renderWith('Play');
    expect(screen.getByText('Play')).toBeInTheDocument();
    expect(screen.queryByText('Select')).not.toBeInTheDocument();
  });

  it('reads "Open" for the confirm hint when the hero\'s primary action is focused on a not-yet-installed entry', () => {
    renderWith('Open');
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.queryByText('Select')).not.toBeInTheDocument();
  });

  it('reads "Details" for the confirm hint when the hero\'s secondary action is focused', () => {
    renderWith('Details');
    expect(screen.getByText('Details')).toBeInTheDocument();
    expect(screen.queryByText('Select')).not.toBeInTheDocument();
  });

  it('leaves the back hint alone regardless of which hero action is focused', () => {
    renderWith('Play');
    expect(screen.getByText('Back')).toBeInTheDocument();
  });
});
