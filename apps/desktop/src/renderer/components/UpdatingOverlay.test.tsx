import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UpdatingOverlay } from './UpdatingOverlay';
import { nodelessFocusableKeys } from '../input/navTrace';

describe('UpdatingOverlay', () => {
  it('names the version and the one-button fallback if the relaunch does not land', () => {
    render(<UpdatingOverlay version="0.1.33" />);
    expect(screen.getByTestId('updating-overlay')).toHaveTextContent(/Updating to 0\.1\.33/);
    expect(screen.getByTestId('updating-overlay')).toHaveTextContent(/Installing the update and restarting/i);
    // The honest fallback — a self-relaunch from a dying process can never be guaranteed.
    expect(screen.getByTestId('updating-overlay')).toHaveTextContent(/press A on your controller or pick\s+Loadkit from your Steam library/i);
  });

  it('registers no focusable — the app is quitting, nothing here is pressable', () => {
    render(<UpdatingOverlay version="0.1.33" />);
    expect(nodelessFocusableKeys()).toEqual([]);
    expect(screen.getByTestId('updating-overlay').querySelector('[data-focusable]')).toBeNull();
  });
});
