import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { init, setFocus, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import type { ActivityEntry, InstallProgress, JobSummary, UpdateStatus } from '@shared/types';
import { Downloads } from './Downloads';
import { nodelessFocusableKeys } from '../input/navTrace';

init({ debug: false, visualDebug: false });

const job = (over: Partial<JobSummary> = {}): JobSummary => ({
  id: 'j1', store: 'epic', gameKey: 'epic:hades', title: 'Hades II', state: 'downloading', percent: 42,
  writtenBytes: 3.1 * 1024 ** 3, totalBytes: 7.4 * 1024 ** 3, canCancel: true, canRetry: false, ...over,
});
const entry = (over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: 'a1', at: '2026-10-20T14:02:00Z', kind: 'fix-applied', gameKey: 'steam:1091500', title: 'Cyberpunk 2077',
  detail: 'Unlock 21:9', recipeId: 'r1', ...over,
});
const recipe = { id: 'r1', title: 'Unlock 21:9', category: 'fix' };
const game = {
  installed: { store: 'steam', appId: '1091500', name: 'Cyberpunk 2077', installDir: '/games/cp' },
  game: null, applicableRecipes: [recipe],
};

interface Harness {
  pushJobs: (j: JobSummary[]) => void; pushUpdate: (s: UpdateStatus) => void;
  epicCancel: ReturnType<typeof vi.fn>; gogRetry: ReturnType<typeof vi.fn>; installNow: ReturnType<typeof vi.fn>;
}
function setup(opts: { jobs?: JobSummary[]; activity?: ActivityEntry[]; library?: unknown[]; update?: UpdateStatus } = {}): Harness {
  let jobsCb: (j: JobSummary[]) => void = () => {};
  let updateCb: (s: UpdateStatus) => void = () => {};
  const h = { epicCancel: vi.fn(() => Promise.resolve()), gogRetry: vi.fn(() => Promise.resolve()), installNow: vi.fn(() => Promise.resolve({ kind: 'installing' })) };
  (window as never as { loadkit: unknown }).loadkit = {
    onJobsChanged: (cb: (j: JobSummary[]) => void) => { jobsCb = cb; cb(opts.jobs ?? []); return () => {}; },
    onActivity: (cb: (e: ActivityEntry[]) => void) => { cb(opts.activity ?? []); return () => {}; },
    onUpdateStatus: (cb: (s: UpdateStatus) => void) => { updateCb = cb; return () => {}; },
    getUpdateStatus: () => Promise.resolve(opts.update ?? { kind: 'idle' }),
    getGameLibrary: () => Promise.resolve(opts.library ?? []),
    onInstallProgress: () => () => {},
    installUpdateNow: h.installNow,
    gameStorage: { get: () => Promise.resolve({ selected: { path: '/home/deck/Games', freeBytes: 412 * 1024 ** 3 } }) },
    gameInstall: { cancel: vi.fn(), retry: h.gogRetry },
    epicInstall: { cancel: h.epicCancel, retry: vi.fn() },
  };
  return { ...h, pushJobs: (j) => act(() => jobsCb(j)), pushUpdate: (s) => act(() => updateCb(s)) } as Harness;
}
const props = () => ({ installs: new Map<string, InstallProgress>(), onBack: vi.fn(), onOpenRecipe: vi.fn(), onOpenGame: vi.fn() });
beforeEach(() => { (window as never as { loadkit?: unknown }).loadkit = undefined; });

describe('Downloads', () => {
  it('shows running jobs with percent, bytes and Cancel', async () => {
    const h = setup({ jobs: [job()] });
    render(<Downloads {...props()} />);
    expect(await screen.findByText('Hades II')).toBeInTheDocument();
    expect(screen.getByText(/42%/)).toBeInTheDocument();
    expect(screen.getByText(/3\.1 GB of 7\.4 GB/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(h.epicCancel).toHaveBeenCalledWith('j1');
  });

  it('puts interrupted jobs under Up next with Retry, using the right store', async () => {
    const h = setup({ jobs: [job({ id: 'g1', store: 'gog', state: 'interrupted', canCancel: false, canRetry: true, percent: undefined })] });
    render(<Downloads {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(h.gogRetry).toHaveBeenCalledWith('g1');
    expect(screen.getByRole('heading', { name: 'Up next' })).toBeInTheDocument();
  });

  it('offers Restart to update for a downloaded Loadkit update', async () => {
    const h = setup({ update: { kind: 'ready', version: '0.1.54' } });
    const onInstallStart = vi.fn();
    render(<Downloads {...props()} onInstallStart={onInstallStart} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }));
    expect(onInstallStart).toHaveBeenCalledWith('0.1.54');
    expect(h.installNow).toHaveBeenCalledOnce();
  });

  it('Revert on an applied fix opens its recipe', async () => {
    setup({ activity: [entry()], library: [game] });
    const p = props();
    render(<Downloads {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revert' }));
    expect(p.onOpenRecipe).toHaveBeenCalledWith(recipe, { installDir: '/games/cp', gameKey: 'steam:1091500' });
  });

  it('falls back to game details when the recipe is gone, and hides the button when the game is gone', async () => {
    setup({ activity: [entry(), entry({ id: 'a2', gameKey: 'steam:9', title: 'Gone' })], library: [{ ...game, applicableRecipes: [] }] });
    const p = props();
    render(<Downloads {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
    expect(p.onOpenGame).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Details|Revert/ })).toHaveLength(1);
  });

  it('lists an app install already in flight', async () => {
    setup();
    const installs = new Map([['retroarch', { id: 'retroarch', phase: 'download' as const, percent: 30 }]]);
    render(<Downloads {...props()} installs={installs} />);
    expect(await screen.findByText('retroarch')).toBeInTheDocument();
    expect(screen.queryByText('Nothing downloading')).toBeNull();
  });

  it('shows the storage path and free space, and nothing invented', async () => {
    setup();
    render(<Downloads {...props()} />);
    expect(await screen.findByText(/\/home\/deck\/Games/)).toBeInTheDocument();
    expect(screen.getByText(/412\.0 GB/)).toBeInTheDocument();
  });

  it('empty: says so and focuses a real control', async () => {
    setup();
    render(<Downloads {...props()} />);
    expect(await screen.findByText('Nothing downloading')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('downloads-back')).toHaveClass('is-focused'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('focuses the first action when there is one', async () => {
    setup({ jobs: [job()] });
    render(<Downloads {...props()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass('is-focused'));
  });

  it('a focused Cancel whose row disappears hands focus to the next row', async () => {
    const h = setup({ jobs: [job(), job({ id: 'j2', title: 'Other', gameKey: 'epic:o' })] });
    render(<Downloads {...props()} />);
    await screen.findByText('Other');
    const cancels = () => screen.getAllByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancels()[0]).toHaveClass('is-focused'));
    await h.pushJobs([job({ id: 'j2', title: 'Other', gameKey: 'epic:o' })]);
    await waitFor(() => expect(cancels()[0]).toHaveClass('is-focused'));
    expect(screen.queryByText('Hades II')).toBeNull();
  });

  it('removing the middle focused row focuses the row after it, not the first', async () => {
    const mk = (id: string) => job({ id, title: `Game ${id}`, gameKey: `epic:${id}` });
    const h = setup({ jobs: [mk('a'), mk('b'), mk('c')] });
    render(<Downloads {...props()} />);
    await screen.findByText('Game c');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Cancel' })[0]).toHaveClass('is-focused'));
    setFocus('downloads::cancel::b');
    await waitFor(() => expect(getCurrentFocusKey()).toBe('downloads::cancel::b'));
    await h.pushJobs([mk('a'), mk('c')]);
    await waitFor(() => expect(screen.queryByText('Game b')).toBeNull());
    await waitFor(() => expect(getCurrentFocusKey()).toBe('downloads::cancel::c'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });
});
