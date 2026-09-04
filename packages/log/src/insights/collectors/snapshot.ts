import type { InsightsSnapshot } from "../types";
import { isInsightsSnapshot } from "../types";

export type SnapshotResult =
  | { ok: true; snapshot: InsightsSnapshot }
  | { ok: false; error: string };

export interface FetchSnapshotOpts {
  url: string;
  token: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function fetchSnapshot(opts: FetchSnapshotOpts): Promise<SnapshotResult> {
  const { url, token, timeoutMs = 5000, fetchImpl = fetch } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const body = (await res.json()) as unknown;
    if (!isInsightsSnapshot(body)) return { ok: false, error: "malformed snapshot" };
    return { ok: true, snapshot: body };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}
