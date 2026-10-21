import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { InstallProgress, JobSummary } from '@shared/types';
import { useAppInstalls, useDownloadsActive } from './downloads';

const job = (state: JobSummary['state']): JobSummary => ({ id: 'j', store: 'gog', gameKey: 'gog:1', title: 'G', state, canCancel: false, canRetry: false });
let pushJobs: (j: JobSummary[]) => void;
let pushInstall: (p: InstallProgress) => void;
beforeEach(() => {
  (window as never as { loadkit: unknown }).loadkit = {
    onJobsChanged: (cb: typeof pushJobs) => { pushJobs = cb; return () => {}; },
    onInstallProgress: (cb: typeof pushInstall) => { pushInstall = cb; return () => {}; },
  };
});

describe('useDownloadsActive', () => {
  it('follows jobs and app installs', () => {
    const { result } = renderHook(() => useDownloadsActive({ kind: 'idle' }, useAppInstalls()));
    expect(result.current).toBe(false);
    act(() => pushJobs([job('downloading')]));
    expect(result.current).toBe(true);
    act(() => pushJobs([]));
    expect(result.current).toBe(false);
    act(() => pushInstall({ id: 'a', phase: 'download', percent: 5 }));
    expect(result.current).toBe(true);
    act(() => pushInstall({ id: 'a', phase: 'done', percent: 100 }));
    expect(result.current).toBe(false);
  });
  it('is active while a Loadkit update downloads', () => {
    const { result } = renderHook(() => useDownloadsActive({ kind: 'downloading', version: '1' }, new Map()));
    expect(result.current).toBe(true);
  });
});
