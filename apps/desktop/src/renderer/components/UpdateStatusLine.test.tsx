import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { UPDATE_READY_FOCUS_KEY, UpdateStatusLine } from './UpdateStatusLine';
import { nodelessFocusableKeys } from '../input/navTrace';
import type { UpdateStatus } from '@shared/types';

init({ debug: false });

const installing = vi.fn(async () => ({ kind: 'installing' as const, via: 'steam' as const }));

describe('UpdateStatusLine', () => {
  it('renders nothing when idle', () => {
    const { container } = render(<UpdateStatusLine status={{ kind: 'idle' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the version being downloaded', () => {
    render(<UpdateStatusLine status={{ kind: 'downloading', version: '0.2.0' }} />);
    expect(screen.getByText(/Downloading update 0\.2\.0\.\.\.$/)).toBeInTheDocument();
  });

  it('shows the download percentage once progress is known', () => {
    render(<UpdateStatusLine status={{ kind: 'downloading', version: '0.2.0', progress: 37 }} />);
    expect(screen.getByText(/Downloading update 0\.2\.0\.\.\. 37%/)).toBeInTheDocument();
  });

  it('confirms a completed update', () => {
    render(<UpdateStatusLine status={{ kind: 'just-updated', version: '0.2.0' }} />);
    expect(screen.getByText(/Updated to 0\.2\.0/)).toBeInTheDocument();
  });

  it('points macOS at the download page', () => {
    render(<UpdateStatusLine status={{ kind: 'available-manual', version: '0.2.0' }} />);
    expect(screen.getByText(/getloadkit\.com/)).toBeInTheDocument();
  });

  // Until 2026-09-07 "ready" was a passive line ("applies when you quit") and the operator sat
  // on a downloaded 0.1.24 for hours without noticing. It is now the one thing here to press.
  describe('ready', () => {
    it('is a real focusable action that says restart to update', () => {
      render(<UpdateStatusLine status={{ kind: 'ready', version: '0.2.0' }} installNow={installing} />);
      const btn = screen.getByTestId('update-ready-action');
      expect(btn).toHaveAttribute('data-focusable', 'true');
      expect(btn).toHaveTextContent(/Update 0\.2\.0 ready - restart to update/);
    });

    it('tells the caller which version is installing the instant Restart is pressed (for the overlay)', async () => {
      const onInstallStart = vi.fn();
      render(<UpdateStatusLine status={{ kind: 'ready', version: '0.4.0' }} installNow={installing} onInstallStart={onInstallStart} />);
      fireEvent.click(screen.getByTestId('update-ready-action'));
      expect(onInstallStart).toHaveBeenCalledTimes(1);
      expect(onInstallStart).toHaveBeenCalledWith('0.4.0');
    });

    it('a click asks main to install now, then shows it is restarting', async () => {
      const installNow = vi.fn(async () => ({ kind: 'installing' as const, via: 'self' as const }));
      render(<UpdateStatusLine status={{ kind: 'ready', version: '0.2.0' }} installNow={installNow} />);
      fireEvent.click(screen.getByTestId('update-ready-action'));
      expect(installNow).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.getByTestId('update-ready-action')).toHaveTextContent(/Restarting to update to 0\.2\.0/));
      // Sticky: a second press while quitting does nothing.
      fireEvent.click(screen.getByTestId('update-ready-action'));
      expect(installNow).toHaveBeenCalledTimes(1);
    });

    it('the controller path: Norigin focus + Enter presses it (what A does on a pad)', async () => {
      const installNow = vi.fn(async () => ({ kind: 'installing' as const, via: 'steam' as const }));
      render(<UpdateStatusLine status={{ kind: 'ready', version: '0.2.0' }} installNow={installNow} />);
      setFocus(UPDATE_READY_FOCUS_KEY);
      await waitFor(() => expect(screen.getByTestId('update-ready-action')).toHaveClass('is-focused'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await waitFor(() => expect(installNow).toHaveBeenCalledTimes(1));
    });

    it('a failed install returns to the truth that still holds: it applies when you quit', async () => {
      const installNow = vi.fn(async () => ({ kind: 'failed' as const, detail: 'boom' }));
      render(<UpdateStatusLine status={{ kind: 'ready', version: '0.2.0' }} installNow={installNow} />);
      fireEvent.click(screen.getByTestId('update-ready-action'));
      await waitFor(() => expect(screen.getByTestId('update-ready-action')).toHaveTextContent(/applies when you quit/));
      // And it can be pressed again.
      fireEvent.click(screen.getByTestId('update-ready-action'));
      expect(installNow).toHaveBeenCalledTimes(2);
    });

    it('a rejected IPC is treated the same as a failed install, never a stuck button', async () => {
      const installNow = vi.fn(async () => { throw new Error('ipc gone'); });
      render(<UpdateStatusLine status={{ kind: 'ready', version: '0.2.0' }} installNow={installNow} />);
      fireEvent.click(screen.getByTestId('update-ready-action'));
      await waitFor(() => expect(screen.getByTestId('update-ready-action')).toHaveTextContent(/applies when you quit/));
    });
  });

  // The hook lives in a component that renders only for `ready`. Any other kind must register
  // nothing — a node-less focusable at (0,0) is the bug class that killed the D-pad twice.
  it.each<UpdateStatus>([
    { kind: 'idle' },
    { kind: 'downloading', version: '0.2.0' },
    { kind: 'ready', version: '0.2.0' },
    { kind: 'just-updated', version: '0.2.0' },
    { kind: 'available-manual', version: '0.2.0' },
  ])('registers no node-less focusable for %j', (status) => {
    render(<UpdateStatusLine status={status} installNow={installing} />);
    expect(nodelessFocusableKeys()).toEqual([]);
  });
});
