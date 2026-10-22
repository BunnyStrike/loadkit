import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { DeveloperSection, DEVELOPER_SWITCH_FOCUS_KEY, DEVELOPER_ADD_KEY_FOCUS_KEY } from './DeveloperSection';
import { mkApi, mkStatus } from './developerTestUtils';

init({ debug: false });

const onStatus = (over = {}) => mkStatus({
  access: { on: true, user: 'deck', port: 2222, endsAt: Date.now() + 42 * 60_000 - 1000, address: '192.168.1.5', command: 'ssh deck@192.168.1.5 -p 2222' },
  ...over,
});
const renderIt = (status = mkStatus(), api = mkApi()) => {
  const r = render(<DeveloperSection status={status} api={api} onHide={() => {}} />);
  return { api, ...r };
};

describe('DeveloperSection', () => {
  it('off: says nothing is listening', () => {
    renderIt();
    expect(screen.getByText('Developer access is off. Nothing is listening.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Developer access' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  });

  it('pressing the switch while off asks main to turn access on', () => {
    const { api } = renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Developer access' }));
    expect(api.setAccess).toHaveBeenCalledWith(true);
  });

  it('on: command, QR, countdown, root note and buttons', async () => {
    const { api } = renderIt(onStatus());
    expect(screen.getByTestId('developer-command').textContent).toBe('ssh deck@192.168.1.5 -p 2222');
    expect(screen.getByTestId('developer-countdown').textContent).toBe('Turns off in 42 min');
    expect(screen.getByText('This is your normal user. sudo only works if it has a password; run passwd once if you want root.')).toBeTruthy();
    expect((await screen.findByAltText('QR code of the ssh command')).getAttribute('src')).toMatch(/^data:image/);
    fireEvent.click(screen.getByRole('button', { name: 'Add an hour' }));
    expect(api.extend).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(api.setAccess).toHaveBeenCalledWith(false);
  });

  it('a refusal shows the error', () => {
    renderIt(mkStatus({ access: { on: false, user: 'deck', port: 2222, error: 'No private network address found.' } }));
    expect(screen.getByTestId('developer-error').textContent).toBe('No private network address found.');
  });

  it('a failed switch press shows the reason returned', async () => {
    const api = mkApi();
    (api.setAccess as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, error: 'sshd is not installed.' });
    renderIt(mkStatus(), api);
    fireEvent.click(screen.getByRole('button', { name: 'Developer access' }));
    expect((await screen.findByTestId('developer-error')).textContent).toBe('sshd is not installed.');
  });

  it('the stuck state shows the error instead of a countdown', () => {
    renderIt(onStatus({ access: { on: true, user: 'deck', port: 2222, endsAt: Date.now(), error: 'Could not stop the SSH unit.' } }));
    expect(screen.getByTestId('developer-error').textContent).toBe('Could not stop the SSH unit.');
    expect(screen.queryByTestId('developer-countdown')).toBeNull();
    expect(screen.queryByText(/Turns off in/)).toBeNull();
  });

  it('firewall blocked access shows the command to run yourself', () => {
    renderIt(mkStatus({ access: { on: false, user: 'deck', port: 2222, firewallBlocked: true, firewallCommand: 'sudo ufw allow 2222/tcp' } }));
    expect(screen.getByText('Your firewall blocks developer access. Run this yourself to allow it:')).toBeTruthy();
    expect(screen.getByText('sudo ufw allow 2222/tcp')).toBeTruthy();
  });

  it('key folder problems list each folder with its fix', () => {
    renderIt(mkStatus({ keyFolderProblems: [{ dir: '/home/deck', command: 'chmod go-w /home/deck' }, { dir: '/home/deck/.ssh', command: 'chmod go-w /home/deck/.ssh' }] }));
    expect(screen.getByText("SSH will ignore your key until these folders aren't writable by others:")).toBeTruthy();
    expect(screen.getByText('/home/deck/.ssh')).toBeTruthy();
    expect(screen.getByText('Fix: chmod go-w /home/deck')).toBeTruthy();
  });

  it('lists keys with fingerprint and Remove', () => {
    const { api } = renderIt(mkStatus({ keys: [{ fingerprint: 'SHA256:abc', type: 'ssh-ed25519', comment: 'me@laptop' }] }));
    expect(screen.getByText('SHA256:abc')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(api.removeKey).toHaveBeenCalledWith('SHA256:abc');
  });

  it('reuse lists existing keys and Use this key adds one', async () => {
    const api = mkApi();
    (api.listExistingKeys as ReturnType<typeof vi.fn>).mockResolvedValue([{ fingerprint: 'SHA256:old', type: 'ssh-rsa', comment: 'x' }]);
    renderIt(mkStatus(), api);
    fireEvent.click(screen.getByRole('button', { name: 'Reuse a key already on this machine' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use this key' }));
    expect(api.addExistingKey).toHaveBeenCalledWith('SHA256:old');
  });

  it('shows history with time and event', () => {
    renderIt(mkStatus({ history: [{ at: 1_700_000_000_000, event: 'timeout' }, { at: 1_699_999_000_000, event: 'key-added' }] }));
    expect(screen.getByText('Access timed out')).toBeTruthy();
    expect(screen.getByText('Key added')).toBeTruthy();
  });

  it('Add a key starts pairing only when pressed, then opens the add-key screen; leaving stops it', async () => {
    const { api } = renderIt(mkStatus());
    expect(api.startPairing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Add a key' })).toBeTruthy());
    expect(api.startPairing).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(api.stopPairing).toHaveBeenCalledTimes(1));
    expect(api.startPairing).toHaveBeenCalledTimes(1);
  });

  it('a refused Add a key stays here and shows why', async () => {
    const api = mkApi();
    (api.startPairing as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, error: 'Turn access on first.' });
    renderIt(mkStatus(), api);
    fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
    expect((await screen.findByTestId('developer-error')).textContent).toBe('Turn access on first.');
    expect(screen.queryByRole('region', { name: 'Add a key' })).toBeNull();
  });

  describe('gamepad focus', () => {
    it('initial focus lands on the switch', async () => {
      renderIt();
      await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_SWITCH_FOCUS_KEY));
    });

    it('every control is a focusable leaf', () => {
      renderIt(onStatus({ keys: [{ fingerprint: 'SHA256:abc', type: 't', comment: 'c' }] }));
      const names = Array.from(document.querySelectorAll('[data-focusable="true"]')).map((e) => e.textContent);
      for (const n of ['Add an hour', 'Turn off', 'Remove', 'Add a key', 'Reuse a key already on this machine', 'Hide developer settings']) {
        expect(names.some((t) => t?.includes(n))).toBe(true);
      }
      expect(document.querySelector('[data-testid="developer-switch"][data-focusable="true"]')).toBeTruthy();
    });

    it('focus moves to the switch when Turn off unmounts the on-panel', async () => {
      const api = mkApi();
      const { rerender } = render(<DeveloperSection status={onStatus()} api={api} onHide={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
      rerender(<DeveloperSection status={mkStatus()} api={api} onHide={() => {}} />);
      await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_SWITCH_FOCUS_KEY));
      expect(document.querySelector('[data-focus-key="' + DEVELOPER_SWITCH_FOCUS_KEY + '"]')).toBeTruthy();
    });

    it('focus moves to Add a key when leaving the add-key screen', async () => {
      renderIt();
      fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
      await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_ADD_KEY_FOCUS_KEY));
    });
  });
});
