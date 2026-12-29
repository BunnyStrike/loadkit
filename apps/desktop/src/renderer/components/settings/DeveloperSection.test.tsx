import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { init, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { DeveloperSection, DEVELOPER_SWITCH_FOCUS_KEY, DEVELOPER_ADD_KEY_FOCUS_KEY, DEVELOPER_DEVTOOLS_FOCUS_KEY, DEVELOPER_DEVTOOLS_CANCEL_FOCUS_KEY } from './DeveloperSection';
import { ADDKEY_DONE_FOCUS_KEY } from './DeveloperAddKey';
import { mkApi, mkStatus } from './developer.test-utils';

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

  it('on: shows how to read live logs, with the full script path', () => {
    renderIt(onStatus({ logScriptPath: '/home/deck/.config/loadkit/developer/bin/loadkit-logs' }));
    expect(screen.getByTestId('developer-logs-hint').textContent)
      .toBe('Live logs: run loadkit-logs in your SSH session (full path: /home/deck/.config/loadkit/developer/bin/loadkit-logs)');
  });

  it('Clear developer logs is available when off and confirms with a status line', async () => {
    const { api } = renderIt();
    expect(screen.queryByTestId('developer-logs-hint')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear developer logs' }));
    expect(api.clearLogs).toHaveBeenCalledTimes(1);
    expect((await screen.findByTestId('developer-logs-cleared')).textContent).toBe('Developer logs cleared.');
  });

  it('a failed clear shows the error and no cleared line', async () => {
    const api = mkApi();
    (api.clearLogs as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, error: "Couldn't clear the logs" });
    renderIt(mkStatus(), api);
    fireEvent.click(screen.getByRole('button', { name: 'Clear developer logs' }));
    expect((await screen.findByTestId('developer-error')).textContent).toBe("Couldn't clear the logs");
    expect(screen.queryByTestId('developer-logs-cleared')).toBeNull();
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

  it('after Use this key the list refreshes and hides keys already added', async () => {
    const api = mkApi();
    const a = { fingerprint: 'SHA256:a', type: 'ssh-rsa', comment: 'a' };
    const b = { fingerprint: 'SHA256:b', type: 'ssh-rsa', comment: 'b' };
    (api.listExistingKeys as ReturnType<typeof vi.fn>).mockResolvedValueOnce([a, b]).mockResolvedValueOnce([b]);
    renderIt(mkStatus({ keys: [] }), api);
    fireEvent.click(screen.getByRole('button', { name: 'Reuse a key already on this machine' }));
    const uses = await screen.findAllByRole('button', { name: 'Use this key' });
    expect(uses).toHaveLength(2);
    fireEvent.click(uses[0]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Use this key' })).toHaveLength(1));
    expect(api.addExistingKey).toHaveBeenCalledWith('SHA256:a');
    expect(api.listExistingKeys).toHaveBeenCalledTimes(2);
  });

  it('hides existing keys already in the keys list', async () => {
    const api = mkApi();
    const a = { fingerprint: 'SHA256:a', type: 'ssh-rsa', comment: 'a' };
    (api.listExistingKeys as ReturnType<typeof vi.fn>).mockResolvedValue([a]);
    renderIt(mkStatus({ keys: [a] }), api);
    fireEvent.click(screen.getByRole('button', { name: 'Reuse a key already on this machine' }));
    expect(await screen.findByText('No other keys found on this machine.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use this key' })).toBeNull();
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
      for (const n of ['Add an hour', 'Turn off', 'Remove', 'Add a key', 'Reuse a key already on this machine', 'Turn off developer mode']) {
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

    it('entering the add-key screen leaves focus on Done, not the switch', async () => {
      renderIt();
      fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
      await screen.findByRole('region', { name: 'Add a key' });
      await waitFor(() => expect(getCurrentFocusKey()).toBe(ADDKEY_DONE_FOCUS_KEY));
      await new Promise((r) => setTimeout(r, 20));
      expect(getCurrentFocusKey()).toBe(ADDKEY_DONE_FOCUS_KEY);
    });

    it('focus moves to Add a key when leaving the add-key screen', async () => {
      renderIt();
      fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
      await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_ADD_KEY_FOCUS_KEY));
    });
  });

  it('Allow DevTools is hidden while access is off and shown while on', () => {
    renderIt();
    expect(screen.queryByRole('button', { name: 'Allow DevTools' })).toBeNull();
    cleanup();
    renderIt(onStatus());
    expect(screen.getByRole('button', { name: 'Allow DevTools' })).toBeTruthy();
  });
  it('live DevTools with access on shows the tunnel command and chrome://inspect', () => {
    renderIt(onStatus({ devtools: { enabled: true, live: true, tunnelCommand: 'ssh -p 2222 -L 9222:127.0.0.1:9222 deck@192.168.1.5' } }));
    expect(screen.getByTestId('developer-devtools-command').textContent).toBe('ssh -p 2222 -L 9222:127.0.0.1:9222 deck@192.168.1.5');
    expect(screen.getByText(/chrome:\/\/inspect/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow DevTools' })).toBeNull();
  });
  it('live DevTools with access off offers Restart to turn off', () => {
    renderIt(mkStatus({ devtools: { enabled: false, live: true } }));
    expect(screen.getByRole('button', { name: 'Restart to turn off' })).toBeTruthy();
  });
});

describe('DeveloperSection DevTools restart confirm', () => {
  const cases = [
    { name: 'Allow DevTools', on: true, text: 'Loadkit will close and reopen through Steam in a few seconds to turn on DevTools.', status: () => onStatus() },
    { name: 'Restart to turn off', on: false, text: 'Loadkit will close and reopen through Steam in a few seconds to turn off DevTools.', status: () => mkStatus({ devtools: { enabled: false, live: true } }) },
  ];
  for (const c of cases) {
    describe(c.name, () => {
      it('shows a confirm panel instead of restarting at once, focused on Cancel', async () => {
        const { api } = renderIt(c.status());
        fireEvent.click(screen.getByRole('button', { name: c.name }));
        expect(screen.getByText(c.text)).toBeTruthy();
        expect(screen.queryByRole('button', { name: c.name })).toBeNull();
        expect(screen.getByRole('button', { name: 'Restart' })).toBeTruthy();
        await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_DEVTOOLS_CANCEL_FOCUS_KEY));
        expect(api.setDevtools).not.toHaveBeenCalled();
      });
      it('Cancel restores the button and focuses it', async () => {
        const { api } = renderIt(c.status());
        fireEvent.click(screen.getByRole('button', { name: c.name }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByText(c.text)).toBeNull();
        expect(screen.getByRole('button', { name: c.name })).toBeTruthy();
        await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_DEVTOOLS_FOCUS_KEY));
        expect(api.setDevtools).not.toHaveBeenCalled();
      });
      it('Restart calls setDevtools and shows Restarting Loadkit with no buttons', async () => {
        const api = mkApi();
        (api.setDevtools as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
        renderIt(c.status(), api);
        fireEvent.click(screen.getByRole('button', { name: c.name }));
        fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
        expect(api.setDevtools).toHaveBeenCalledWith(c.on);
        expect(screen.getByRole('status').textContent).toBe('Restarting Loadkit…');
        expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
        expect(screen.queryByRole('button', { name: c.name })).toBeNull();
        await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_SWITCH_FOCUS_KEY));
      });
      it('a refusal shows the error and restores the button with focus', async () => {
        const api = mkApi();
        (api.setDevtools as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, error: 'Not enough time left — add an hour first' });
        renderIt(c.status(), api);
        fireEvent.click(screen.getByRole('button', { name: c.name }));
        fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
        expect((await screen.findByTestId('developer-error')).textContent).toBe('Not enough time left — add an hour first');
        expect(screen.queryByText('Restarting Loadkit…')).toBeNull();
        expect(screen.getByRole('button', { name: c.name })).toBeTruthy();
        await waitFor(() => expect(getCurrentFocusKey()).toBe(DEVELOPER_DEVTOOLS_FOCUS_KEY));
      });
      it('gives the button back if the app is still here 30 s after an accepted restart', () => {
        vi.useFakeTimers();
        try {
          const api = mkApi();
          (api.setDevtools as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
          renderIt(c.status(), api);
          fireEvent.click(screen.getByRole('button', { name: c.name }));
          fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
          act(() => { vi.advanceTimersByTime(29_999); });
          expect(screen.getByText('Restarting Loadkit…')).toBeTruthy();
          act(() => { vi.advanceTimersByTime(1); });
          expect(screen.queryByText('Restarting Loadkit…')).toBeNull();
          expect(screen.getByText("Loadkit didn't restart. Try again, or quit and reopen it.")).toBeTruthy();
          expect(screen.getByRole('button', { name: c.name })).toBeTruthy();
        } finally {
          vi.useRealTimers();
        }
      });
    });
  }
});

describe('DeveloperSection hide and logs note', () => {
  it('Hide is disabled with a note while DevTools is live', () => {
    renderIt(onStatus({ devtools: { enabled: true, live: true, tunnelCommand: 'x' } }));
    expect((screen.getByRole('button', { name: 'Turn off developer mode' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Restart Loadkit to fully turn off DevTools.')).toBeTruthy();
  });
  it('Hide is enabled otherwise, even with access on', () => {
    renderIt(onStatus());
    expect((screen.getByRole('button', { name: 'Turn off developer mode' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('Restart Loadkit to fully turn off DevTools.')).toBeNull();
  });
  it('a failed clear shows the error; the cleared note resets when access changes', async () => {
    const api = mkApi();
    (api.clearLogs as any) = vi.fn(() => Promise.resolve({ ok: false as const, error: "Couldn't clear developer logs." }));
    const { rerender } = render(<DeveloperSection status={mkStatus()} api={api} onHide={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear developer logs' }));
    expect((await screen.findByTestId('developer-error')).textContent).toBe("Couldn't clear developer logs.");
    cleanup();
    const api2 = mkApi();
    const r = render(<DeveloperSection status={mkStatus()} api={api2} onHide={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear developer logs' }));
    await screen.findByTestId('developer-logs-cleared');
    r.rerender(<DeveloperSection status={onStatus()} api={api2} onHide={() => {}} />);
    expect(screen.queryByTestId('developer-logs-cleared')).toBeNull();
    void rerender;
  });
});
