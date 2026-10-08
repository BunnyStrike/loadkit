import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CatalogNotice } from './ReadOnlyCatalog';
afterEach(() => vi.useRealTimers());
it('expires visible policy freshness while the page stays open', async () => {
  vi.useFakeTimers(); const now = Date.now();
  render(<CatalogNotice status={{ mode: 'read-only', source: 'signed-cache', version: 1, issuedAt: now, expiresAt: now + 10_000, policyFresh: true, refreshing: false, lastCheckedAt: now, nextRefreshAt: null, error: null }} />);
  expect(screen.getByText('Catalog policy is current.')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText(/Catalog policy is out of date/)).toBeTruthy();
  expect(screen.queryByText('Catalog policy is current.')).toBeNull();
});
