import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusable, setFocus, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { StatusChip } from '@novalite/rig-ui';
import type { StatusTone } from '@novalite/rig-ui';
import type {
  ActivityEntry, GameLibraryEntry, InstallProgress, JobSummary, RecipeEntry, UpdateStatus,
} from '@shared/types';
import { isInstalledLibraryGame, libraryGameKey } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { Screen } from '../components/Screen';
import { FocusButton } from '../components/FocusButton';
import { useInstallNow } from '../components/UpdateStatusLine';
import { formatBytes, isRunningJob } from '../lib/downloads';
import type { RecipeCtx } from './GameDetails';

const ROOT_KEY = 'downloads-root';
export const DOWNLOADS_BACK_KEY = 'downloads::back';
const cancelKey = (id: string) => `downloads::cancel::${id}`;
const retryKey = (id: string) => `downloads::retry::${id}`;
const restartKey = 'downloads::restart';
const activityKey = (id: string) => `downloads::activity::${id}`;

const STATE_LABEL: Partial<Record<JobSummary['state'], string>> = {
  queued: 'Waiting to start', preflight: 'Getting ready', downloading: 'Downloading', adopting: 'Taking over',
  verifying: 'Checking files', configuring: 'Finishing setup', interrupted: 'Stopped before finishing',
  failed: 'Did not finish', 'recovery-needed': 'Needs repair',
};
const STORE_LABEL = { gog: 'GOG', epic: 'Epic' } as const;

const KIND: Record<ActivityEntry['kind'], { tone: StatusTone; label: string; verb: string }> = {
  'fix-applied': { tone: 'success', label: 'Applied', verb: 'Applied' },
  'fix-reverted': { tone: 'neutral', label: 'Reverted', verb: 'Reverted' },
  'install-finished': { tone: 'success', label: 'Installed', verb: 'Installed' },
  'install-failed': { tone: 'danger', label: 'Failed', verb: 'Install failed for' },
  benchmark: { tone: 'info', label: 'Benchmark', verb: 'Benchmarked' },
  'repair-needed': { tone: 'danger', label: 'Needs repair', verb: 'Needs repair:' },
};

function when(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Reports to the page when it unmounts while it holds focus, so the page can hand focus on. */
function useLostFocus(keys: string[], onLost: (key: string) => void) {
  const live = useRef({ keys, onLost });
  useEffect(() => { live.current = { keys, onLost }; });
  useEffect(() => () => {
    const current = getCurrentFocusKey();
    if (live.current.keys.includes(current)) live.current.onLost(current);
  }, []);
}

function Bar({ percent }: { percent?: number }) {
  return (
    <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
      className="h-[0.5em] overflow-hidden rounded-full bg-surface-2">
      <div className="h-full bg-info transition-[width]" style={{ width: `${Math.max(0, Math.min(100, percent ?? 0))}%` }} />
    </div>
  );
}

function Card({ children, tone }: { children: React.ReactNode; tone?: 'info' }) {
  return (
    <div className={`flex flex-wrap items-center gap-4 rounded-tile border bg-surface p-4 ${tone === 'info' ? 'border-info' : 'border-line'}`}>
      {children}
    </div>
  );
}

function JobRow({ job, onCancel, onRetry, onLost }: {
  job: JobSummary; onCancel: (j: JobSummary) => void; onRetry: (j: JobSummary) => void; onLost: (key: string) => void;
}) {
  useLostFocus([cancelKey(job.id), retryKey(job.id)], onLost);
  const running = isRunningJob(job);
  const detail = job.writtenBytes !== undefined && job.totalBytes
    ? `${formatBytes(job.writtenBytes)} of ${formatBytes(job.totalBytes)}` : null;
  return (
    <Card tone={running ? 'info' : undefined}>
      <div className="flex min-w-[14em] flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-display text-[1.05em] font-semibold text-fg">{job.title}</span>
          {running && (
            <span className="font-mono text-[0.8em] text-info">
              {job.percent !== undefined ? `${Math.round(job.percent)}%` : STATE_LABEL[job.state]}{detail ? ` · ${detail}` : ''}
            </span>
          )}
        </div>
        {running && <Bar percent={job.percent} />}
        <div className="flex items-center gap-2 text-[0.82em] text-muted">
          <StatusChip tone={running || job.state === 'queued' ? 'info' : 'danger'}>{STATE_LABEL[job.state] ?? job.state}</StatusChip>
          <span>{STORE_LABEL[job.store]} · installing with Loadkit</span>
        </div>
      </div>
      <div className="flex gap-2">
        {job.canRetry && <FocusButton focusKey={retryKey(job.id)} scrollOnFocus onPress={() => onRetry(job)}>Retry</FocusButton>}
        {job.canCancel && <FocusButton focusKey={cancelKey(job.id)} variant="ghost" scrollOnFocus onPress={() => onCancel(job)}>Cancel</FocusButton>}
      </div>
    </Card>
  );
}

function AppInstallRow({ install }: { install: InstallProgress }) {
  return (
    <Card tone="info">
      <div className="flex min-w-[14em] flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-display text-[1.05em] font-semibold text-fg">{install.id}</span>
          {install.percent !== null && <span className="font-mono text-[0.8em] text-info">{Math.round(install.percent)}%</span>}
        </div>
        <Bar percent={install.percent ?? undefined} />
        <div className="text-[0.82em] text-muted">{install.line ?? (install.phase === 'install' ? 'Installing' : 'Downloading')}</div>
      </div>
    </Card>
  );
}

function UpdateRow({ status, onInstallStart, onLost }: {
  status: Extract<UpdateStatus, { kind: 'downloading' | 'ready' }>;
  onInstallStart?: (version: string) => void; onLost: (key: string) => void;
}) {
  const { state, press } = useInstallNow();
  useLostFocus([restartKey], onLost);
  const ready = status.kind === 'ready';
  return (
    <Card tone={ready ? undefined : 'info'}>
      <div className="flex min-w-[14em] flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-display text-[1.05em] font-semibold text-fg">Loadkit {status.version}</span>
          {!ready && typeof status.progress === 'number' && <span className="font-mono text-[0.8em] text-info">{status.progress}%</span>}
        </div>
        {!ready && <Bar percent={status.progress} />}
        <div className="text-[0.82em] text-muted">
          {ready
            ? state === 'failed' ? `Couldn't restart now - ${status.version} applies when you quit`
              : state === 'installing' ? `Restarting to update to ${status.version}...` : "Downloaded. Restart when you're not playing."
            : 'Downloading the update'}
        </div>
      </div>
      {ready && (
        <FocusButton focusKey={restartKey} variant="primary" scrollOnFocus
          onPress={() => { onInstallStart?.(status.version); press(); }}>Restart to update</FocusButton>
      )}
    </Card>
  );
}

function ActivityRow({ entry, action, onLost }: {
  entry: ActivityEntry; action?: { label: string; onPress: () => void }; onLost: (key: string) => void;
}) {
  useLostFocus([activityKey(entry.id)], onLost);
  const kind = KIND[entry.kind];
  return (
    <li className="flex flex-wrap items-center gap-3 border-t border-line py-3 text-[0.9em]">
      <StatusChip tone={kind.tone}>{kind.label}</StatusChip>
      <span className="min-w-[12em] flex-1">
        {kind.verb} <b className="font-semibold text-fg">{entry.title}</b>
        {entry.detail ? <span className="text-muted"> · {entry.detail}</span> : null}
      </span>
      {action && <FocusButton focusKey={activityKey(entry.id)} variant="ghost" scrollOnFocus onPress={action.onPress}>{action.label}</FocusButton>}
      <span className="font-mono text-[0.85em] text-muted-2">{when(entry.at)}</span>
    </li>
  );
}

type StorageView = { path: string; freeBytes: number | null };

/** The Downloads & activity page: what Loadkit is installing, what is waiting, what it changed. */
export function Downloads({ onBack, onOpenRecipe, onOpenGame, onInstallStart, installs }: {
  onBack: () => void;
  /** App installs in flight, owned by App so the top-bar dot and this page read one state. */
  installs: Map<string, InstallProgress>;
  /** Open a fix the activity log names (Revert). */
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  onOpenGame: (entry: GameLibraryEntry) => void;
  onInstallStart?: (version: string) => void;
}) {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[] | null>(null);
  const [library, setLibrary] = useState<GameLibraryEntry[]>([]);
  const [update, setUpdate] = useState<UpdateStatus>({ kind: 'idle' });
  const [storage, setStorage] = useState<StorageView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { ref, focusKey } = useFocusable({ focusKey: ROOT_KEY, trackChildren: true, saveLastFocusedChild: true, forceFocus: true });

  useEffect(() => {
    const lk = window.loadkit;
    const offs: Array<() => void> = [];
    if (lk?.onJobsChanged) offs.push(lk.onJobsChanged(setJobs));
    if (lk?.onActivity) offs.push(lk.onActivity(setActivity));
    if (!lk) return;
    if (lk.onUpdateStatus) offs.push(lk.onUpdateStatus(setUpdate));
    void lk.getUpdateStatus?.().then(setUpdate).catch(() => {});
    void lk.getGameLibrary?.().then(setLibrary).catch(() => {});
    void lk.gameStorage?.get().then((s) => setStorage({ path: s.selected.path, freeBytes: s.selected.freeBytes })).catch(() => {});
    return () => offs.forEach((off) => off());
  }, []);

  // A host without the job/activity channels has nothing to wait for.
  const hasChannels = !!window.loadkit?.onJobsChanged && !!window.loadkit?.onActivity;
  const running = (jobs ?? []).filter(isRunningJob);
  const upNext = (jobs ?? []).filter((j) => !isRunningJob(j) && j.state !== 'ready');
  const updateRow = update.kind === 'downloading' || update.kind === 'ready' ? update : null;
  const nowCount = running.length + installs.size + (update.kind === 'downloading' ? 1 : 0);

  const resolve = useCallback((entry: ActivityEntry): { label: string; onPress: () => void } | undefined => {
    const game = library.find((g) => libraryGameKey(g) === entry.gameKey);
    if (!game) return undefined;
    if (entry.kind === 'fix-applied') {
      const recipe = isInstalledLibraryGame(game) ? game.applicableRecipes.find((r) => r.id === entry.recipeId) : undefined;
      if (recipe && isInstalledLibraryGame(game)) {
        const ctx = { installDir: game.installed.installDir, gameKey: entry.gameKey };
        return { label: 'Revert', onPress: () => onOpenRecipe(recipe, ctx) };
      }
      return { label: 'Details', onPress: () => onOpenGame(game) };
    }
    if (entry.kind === 'repair-needed') return { label: 'Details', onPress: () => onOpenGame(game) };
    return undefined;
  }, [library, onOpenRecipe, onOpenGame]);

  // The page's focusable keys in on-screen order, so a vanished focused control can hand focus
  // to whatever now sits where it was.
  const order = useMemo(() => {
    const keys = [DOWNLOADS_BACK_KEY];
    for (const j of running) { if (j.canRetry) keys.push(retryKey(j.id)); if (j.canCancel) keys.push(cancelKey(j.id)); }
    if (updateRow?.kind === 'ready') keys.push(restartKey);
    for (const j of upNext) { if (j.canRetry) keys.push(retryKey(j.id)); if (j.canCancel) keys.push(cancelKey(j.id)); }
    for (const e of activity ?? []) if (resolve(e)) keys.push(activityKey(e.id));
    return keys;
  }, [running, upNext, updateRow?.kind, activity, resolve]);

  const prevOrder = useRef<string[]>([]);
  const lost = useRef<string | null>(null);
  const onLost = useCallback((key: string) => { lost.current = key; }, []);
  const settled = useRef(false);
  useEffect(() => {
    if (hasChannels && (jobs === null || activity === null)) return;
    if (!settled.current) {
      settled.current = true;
      setFocus(order[1] ?? DOWNLOADS_BACK_KEY);
    } else if (lost.current) {
      const idx = Math.max(0, prevOrder.current.indexOf(lost.current));
      lost.current = null;
      setFocus(order[idx] ?? order[order.length - 1]);
    }
    prevOrder.current = order;
  }, [order, jobs, activity, hasChannels]);

  const act = (run: () => Promise<unknown> | undefined) => {
    setError(null);
    void Promise.resolve(run()).catch(() => setError('That did not work. Try again in a moment.'));
  };
  const api = (job: JobSummary) => (job.store === 'gog' ? window.loadkit.gameInstall : window.loadkit.epicInstall);
  const onCancel = (job: JobSummary) => act(() => api(job).cancel(job.id));
  const onRetry = (job: JobSummary) => act(() => api(job).retry(job.id));

  const empty = nowCount === 0 && upNext.length === 0 && !updateRow;
  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="mx-auto w-full max-w-[90em] gap-6 px-shell pb-8">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Downloads</h1>
            <p className="mt-2 text-[0.85em] text-muted">Everything Loadkit is installing, updating or changing on this device.</p>
          </div>
          <FocusButton testId="downloads-back" focusKey={DOWNLOADS_BACK_KEY} onPress={onBack}>Back</FocusButton>
        </header>
        {error && <p role="alert" className="text-[0.85em] text-danger">{error}</p>}
        <div className="flex flex-wrap items-start gap-7">
          <div className="flex min-w-[20em] flex-[999_1_30em] flex-col gap-4">
            <h2 className="font-mono text-[0.75em] font-semibold uppercase tracking-[0.12em] text-muted">Now</h2>
            {running.map((j) => <JobRow key={j.id} job={j} onCancel={onCancel} onRetry={onRetry} onLost={onLost} />)}
            {[...installs.values()].map((i) => <AppInstallRow key={i.id} install={i} />)}
            {update.kind === 'downloading' && <UpdateRow status={update} onLost={onLost} />}
            {nowCount === 0 && <p className="text-[0.9em] text-muted">Nothing downloading</p>}

            {(upNext.length > 0 || update.kind === 'ready') && (
              <>
                <h2 className="mt-2 font-mono text-[0.75em] font-semibold uppercase tracking-[0.12em] text-muted">Up next</h2>
                {upNext.map((j) => <JobRow key={j.id} job={j} onCancel={onCancel} onRetry={onRetry} onLost={onLost} />)}
                {update.kind === 'ready' && <UpdateRow status={update} onInstallStart={onInstallStart} onLost={onLost} />}
              </>
            )}
            {empty && <p className="text-[0.85em] text-muted-2">Installs, updates and fixes will show up here as they happen.</p>}

            <h2 className="mt-2 font-mono text-[0.75em] font-semibold uppercase tracking-[0.12em] text-muted">Recent activity</h2>
            {(activity ?? []).length === 0
              ? <p className="text-[0.9em] text-muted">No activity yet</p>
              : <ul>{(activity ?? []).map((e) => <ActivityRow key={e.id} entry={e} action={resolve(e)} onLost={onLost} />)}</ul>}
          </div>

          <aside aria-label="Storage" className="flex min-w-[16em] flex-[1_1_18em] flex-col gap-3 rounded-tile border border-line bg-surface p-5">
            <h2 className="font-mono text-[0.75em] font-semibold uppercase tracking-[0.12em] text-muted">Storage</h2>
            {storage ? (
              <>
                <div className="font-display text-[1.6em] font-bold">
                  {storage.freeBytes === null ? 'Free space unavailable' : <>{formatBytes(storage.freeBytes)} <span className="text-[0.55em] font-normal text-muted">free</span></>}
                </div>
                <p className="[overflow-wrap:anywhere] text-[0.82em] leading-relaxed text-muted">Games folder: {storage.path}<br />Change it in Settings.</p>
              </>
            ) : <p className="text-[0.85em] text-muted">Storage details are not available.</p>}
          </aside>
        </div>
      </Screen>
    </FocusProvider>
  );
}
