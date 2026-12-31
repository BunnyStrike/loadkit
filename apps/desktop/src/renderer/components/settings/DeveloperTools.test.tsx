import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { DeveloperTools } from './DeveloperTools';
import { mkApi, mkStatus, mkTools } from './developer.test-utils';
import type { DoctorReport } from '@shared/types';

init({ debug: false });

const allOn = { logs: true, doctor: true, keepAwake: true, shell: true, push: true, agent: true };
const REPORT: DoctorReport = {
  at: 1,
  checks: [{ id: 'tailscale', label: 'Tailscale', state: 'warn', detail: 'Connected, but Tailscale SSH is off.', fix: 'sudo tailscale set --ssh' }],
  tailscale: { installed: true, running: true, ssh: false, dnsName: 'box.ts.net', sshCommand: 'ssh deck@box.ts.net' },
  wakeOnLan: { interface: 'enp1s0', mac: 'aa:bb:cc:dd:ee:ff', wol: 'g' },
};

describe('DeveloperTools', () => {
  it('shows six switches, all off, and no tool panels', () => {
    render(<DeveloperTools status={mkStatus({ tools: mkTools() })} api={mkApi()} />);
    for (const id of ['logs', 'doctor', 'keepAwake', 'shell', 'push', 'agent']) {
      const sw = screen.getByTestId(`developer-tool-${id}`);
      expect(sw.getAttribute('aria-checked')).toBe('false');
      expect(sw.getAttribute('data-focusable')).toBe('true');
    }
    expect(screen.queryByTestId('developer-logs')).toBeNull();
    expect(screen.queryByTestId('developer-agent')).toBeNull();
  });

  it('a switch asks main to turn that one tool on', () => {
    const api = mkApi();
    render(<DeveloperTools status={mkStatus({ tools: mkTools() })} api={api} />);
    fireEvent.click(screen.getByTestId('developer-tool-agent'));
    expect(api.setTool).toHaveBeenCalledWith('agent', true);
  });

  it('runs the device check once when a tool that shows it turns on', async () => {
    const api = mkApi();
    (api.runDoctor as ReturnType<typeof vi.fn>).mockResolvedValue(REPORT);
    render(<DeveloperTools status={mkStatus({ tools: mkTools({ on: { ...mkTools().on, doctor: true, shell: true, keepAwake: true } }) })} api={api} />);
    expect((await screen.findByTestId('developer-check-tailscale')).textContent).toContain('sudo tailscale set --ssh');
    expect(api.runDoctor).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('developer-shell-command').textContent).toBe('ssh deck@box.ts.net');
    expect(screen.getByText(/wakeonlan aa:bb:cc:dd:ee:ff/)).toBeTruthy();
  });

  it('logs: shows recent lines and exports to a file', async () => {
    const api = mkApi();
    render(<DeveloperTools status={mkStatus({ tools: mkTools({ on: { ...mkTools().on, logs: true } }) })} api={api} />);
    expect(await screen.findByText(/\[main\] started/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export to a file' }));
    expect((await screen.findByTestId('developer-logs-exported')).textContent).toContain('/home/deck/loadkit-export.log');
  });

  it('push: valid builds can run, recipes are checked but not installed', async () => {
    const api = mkApi();
    const tools = mkTools({
      on: allOn,
      agent: { listening: true, socketPath: '/run/user/1000/loadkit/agent.sock', tokenPath: '/run/user/1000/loadkit/agent.token' },
      push: {
        inboxPath: '/home/deck/.config/loadkit/developer/inbox',
        builds: [{ name: 'new.AppImage', size: 10, at: 1, sha256: 'abc', valid: true }, { name: 'x.sh', size: 1, at: 1, sha256: '', valid: false, problem: 'Name it something.AppImage, with letters, digits, dots or dashes.' }],
        recipes: [{ name: 'r.json', size: 1, at: 1, valid: true, recipeId: 'fix-stutter', title: 'Fix the stutter', steps: 2 }],
      },
    });
    render(<DeveloperTools status={mkStatus({ tools })} api={api} />);
    const row = screen.getByTestId('developer-build-new.AppImage');
    fireEvent.click(row.querySelector('button')!);
    await waitFor(() => expect(api.runBuild).toHaveBeenCalledWith('new.AppImage'));
    expect(screen.getByTestId('developer-build-x.sh').querySelectorAll('button').length).toBeLessThanOrEqual(1);
    expect(screen.getByTestId('developer-recipe-r.json').textContent).toContain('Valid: Fix the stutter (2 steps)');
    expect(screen.getByText(/checked against the recipe format, not installed/)).toBeTruthy();
    expect(screen.getByTestId('developer-agent-command').textContent).toContain('--unix-socket /run/user/1000/loadkit/agent.sock');
  });

  it('games: shows the followed track, and plays, switches, stops and removes', async () => {
    const api = mkApi();
    const b = (build: string) => ({ build, valid: true });
    const tools = mkTools({ on: { ...mkTools().on, push: true }, push: { inboxPath: '/in', builds: [], recipes: [], games: [
      { id: 'mine', name: 'My Game', track: 'dev', tracks: [{ name: 'beta', builds: [b('20261229-100000')] }, { name: 'dev', builds: [b('20261230-100000-abc1234')] }] },
      { id: 'other', name: 'Other', track: 'dev', tracks: [{ name: 'dev', builds: [b('20261230-110000')] }], running: { track: 'dev', build: '20261230-110000', startedAt: 1 } },
    ] } });
    render(<DeveloperTools status={mkStatus({ tools })} api={api} />);
    const mine = within(screen.getByTestId('developer-game-mine'));
    expect(screen.getByTestId('developer-game-mine').textContent).toContain('My Game · dev 20261230-100000-abc1234');
    fireEvent.click(mine.getByRole('button', { name: 'Play' }));
    fireEvent.click(mine.getByRole('button', { name: 'Switch to beta' }));
    fireEvent.click(mine.getByRole('button', { name: 'Remove' }));
    expect(api.removePushedGame).not.toHaveBeenCalled();
    fireEvent.click(mine.getByRole('button', { name: 'Press again to delete every build' }));
    const other = within(screen.getByTestId('developer-game-other'));
    fireEvent.click(other.getByRole('button', { name: 'Stop' }));
    expect(other.queryByRole('button', { name: 'Remove' })).toBeNull();
    await waitFor(() => expect(api.stopPushedGame).toHaveBeenCalledWith('other'));
    expect(api.playPushedGame).toHaveBeenCalledWith('mine');
    expect(api.followTrack).toHaveBeenCalledWith('mine', 'beta');
    expect(api.removePushedGame).toHaveBeenCalledWith('mine');
  });

  it('Run is disabled with the reason in Game Mode', () => {
    const tools = mkTools({ on: { ...mkTools().on, push: true }, push: { inboxPath: '/in', builds: [{ name: 'new.AppImage', size: 10, at: 1, sha256: 'abc', valid: true }], recipes: [], runBlocked: 'Switch to Desktop Mode to run a test build.' } });
    render(<DeveloperTools status={mkStatus({ tools })} api={mkApi()} />);
    expect(screen.getByText('Switch to Desktop Mode to run a test build.')).toBeTruthy();
  });
});
