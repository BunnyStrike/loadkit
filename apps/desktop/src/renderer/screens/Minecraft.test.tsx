import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { MinecraftState } from '@shared/minecraft';
import { Minecraft, collidingNames } from './Minecraft';

init({ debug: false });

const base: MinecraftState = { status: 'ok', instances: [], tiles: [], canPinToSteam: true };
const show = (state: Partial<MinecraftState>, on: Partial<{ pin: () => void; unpin: () => void; launch: () => void }> = {}) =>
  render(<Minecraft state={{ ...base, ...state }}
    onPin={on.pin ?? vi.fn()} onUnpin={on.unpin ?? vi.fn()} onLaunch={on.launch ?? vi.fn()} />);

describe('Minecraft hub — statuses', () => {
  // Each status has a different remedy, so each must say something different. Collapsing them
  // sends the operator to the wrong fix.
  it('offers Install when Prism is missing, not an empty list', () => {
    show({ status: 'prism-not-installed' });
    expect(screen.getByText(/install prism/i)).toBeTruthy();
  });

  it('says so when Prism has never been opened', () => {
    show({ status: 'never-launched', message: 'Launch it once.' });
    expect(screen.getByText(/open prism once/i)).toBeTruthy();
    expect(screen.getByText(/launch it once/i)).toBeTruthy();
  });

  it('surfaces the reason when the instances directory is unreadable', () => {
    show({ status: 'unreadable', message: 'Could not read /i: EACCES' });
    expect(screen.getByText(/could not read your minecraft instances/i)).toBeTruthy();
    expect(screen.getByText(/EACCES/)).toBeTruthy();
  });

  it('does not claim Prism is missing when it is merely unopened', () => {
    show({ status: 'never-launched' });
    expect(screen.queryByText(/install prism/i)).toBeNull();
  });
});

describe('Minecraft hub — instances and worlds', () => {
  it('lists a world under its instance and launches it', () => {
    const launch = vi.fn();
    show({ instances: [{ id: 'v', name: 'Vanilla', worlds: ['MyBase'] }] }, { launch });
    const row = screen.getByText('MyBase').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Play' }));
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: 'v', target: { kind: 'world', world: 'MyBase' },
    }));
  });

  it('launches the instance itself', () => {
    const launch = vi.fn();
    show({ instances: [{ id: 'v', name: 'Vanilla', worlds: [] }] }, { launch });
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'v', target: { kind: 'instance' } }));
  });

  // Pinning writes a Steam shortcut, which only works on Linux. Offering a button that always
  // fails is worse than explaining why it is absent.
  it('explains rather than hides why pinning is unavailable on macOS', () => {
    show({ canPinToSteam: false, instances: [{ id: 'v', name: 'Vanilla', worlds: ['W'] }] });
    expect(screen.getByText(/linux-only/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pin to Steam' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull();
  });
});

describe('Minecraft hub — instances that share a display name', () => {
  // The real device holds two instances both named 26.2, in directories 26.2 and 26.2(1).
  const twins: MinecraftState['instances'] = [
    { id: '26.2', name: '26.2', worlds: [] },
    { id: '26.2(1)', name: '26.2', worlds: [] },
  ];

  it('shows the directory for BOTH colliding instances, so neither row is ambiguous', () => {
    show({ instances: twins });
    expect(screen.getByText('26.2(1)')).toBeTruthy();
    // Two headings named 26.2, and the directory shown alongside each.
    expect(screen.getAllByText('26.2')).toHaveLength(2 + 1);
  });

  it('does NOT clutter a unique name with its directory', () => {
    show({ instances: [{ id: 'vanilla-dir', name: 'Vanilla', worlds: [] }] });
    expect(screen.queryByText('vanilla-dir')).toBeNull();
  });

  // Mirrors the Games screen's key-collision guard: any React warning here is unexpected, and a
  // duplicate `key` would corrupt focus and re-render behaviour on the couch.
  it('renders twins without a React duplicate-key warning', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    show({ instances: twins });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('Minecraft hub — pinned tiles', () => {
  const pinned = (stale: false | 'instance-missing' | 'world-missing') => ({
    tile: { instanceId: 'v', name: 'MyBase', target: { kind: 'world' as const, world: 'MyBase' } },
    stale,
  });

  it('unpins by the tile key', () => {
    const unpin = vi.fn();
    show({ tiles: [pinned(false)] }, { unpin });
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    expect(unpin).toHaveBeenCalledWith('v::world::MyBase');
  });

  // A pin whose target vanished is KEPT and labelled. Silently dropping it reads as a bug to
  // the person who chose it.
  it('keeps a stale pin visible and says why it is stale', () => {
    show({ tiles: [pinned('world-missing')] });
    expect(screen.getByText('MyBase')).toBeTruthy();
    expect(screen.getByText(/world no longer exists/i)).toBeTruthy();
  });

  it('distinguishes a missing instance from a missing world', () => {
    show({ tiles: [pinned('instance-missing')] });
    expect(screen.getByText(/instance no longer exists/i)).toBeTruthy();
  });
});

describe('collidingNames', () => {
  it('returns only names shared by more than one instance', () => {
    const out = collidingNames([
      { id: 'a', name: '26.2', worlds: [] },
      { id: 'b', name: '26.2', worlds: [] },
      { id: 'c', name: 'Unique', worlds: [] },
    ]);
    expect([...out]).toEqual(['26.2']);
  });

  it('is empty when every name is distinct', () => {
    expect(collidingNames([{ id: 'a', name: 'A', worlds: [] }]).size).toBe(0);
  });
});
