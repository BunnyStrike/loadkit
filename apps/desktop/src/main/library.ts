import type { LibraryData } from '../shared/types';

export type QueuedWrite =
  | { kind: 'favorite'; slug: string; on: boolean }
  | { kind: 'launch'; slug: string };

export interface LibraryDeps {
  getToken(): string | null;
  readCache(): LibraryData | null;
  writeCache(d: LibraryData): void;
  readQueue(): QueuedWrite[];
  writeQueue(q: QueuedWrite[]): void;
  fetchImpl?: typeof fetch;
  base?: string;
}

export interface LibraryService {
  getLibrary(): Promise<LibraryData>;
  toggleFavorite(slug: string, on: boolean): Promise<void>;
  recordLaunch(slug: string): Promise<void>;
  flushQueue(): Promise<void>;
}

const DEFAULT_BASE = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';
const TIMEOUT_MS = 6000;
const EMPTY: LibraryData = { favorites: [], recent: [] };

export function createLibraryService(deps: LibraryDeps): LibraryService {
  const doFetch = deps.fetchImpl ?? fetch;
  const base = deps.base ?? DEFAULT_BASE;

  function authHeaders(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  }

  /** POST a write; true on 2xx, false on any failure (caller queues on false). */
  async function post(token: string, path: string, body: unknown): Promise<boolean> {
    try {
      const res = await doFetch(`${base}/api/me/${path}`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  function enqueue(w: QueuedWrite): void {
    deps.writeQueue([...deps.readQueue(), w]);
  }

  async function send(token: string, w: QueuedWrite): Promise<boolean> {
    return w.kind === 'favorite'
      ? post(token, 'favorites', { slug: w.slug, on: w.on })
      : post(token, 'launched', { slug: w.slug });
  }

  return {
    async getLibrary() {
      const token = deps.getToken();
      if (!token) return EMPTY;
      try {
        const res = await doFetch(`${base}/api/me/library`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`library ${res.status}`);
        const data = (await res.json()) as LibraryData;
        if (!Array.isArray(data?.favorites) || !Array.isArray(data?.recent)) throw new Error('malformed');
        deps.writeCache(data);
        return data;
      } catch {
        return deps.readCache() ?? EMPTY;
      }
    },

    async toggleFavorite(slug, on) {
      const token = deps.getToken();
      if (!token) return;
      const w: QueuedWrite = { kind: 'favorite', slug, on };
      if (!(await send(token, w))) enqueue(w);
    },

    async recordLaunch(slug) {
      const token = deps.getToken();
      if (!token) return;
      const w: QueuedWrite = { kind: 'launch', slug };
      if (!(await send(token, w))) enqueue(w);
    },

    async flushQueue() {
      const token = deps.getToken();
      if (!token) return;
      const pending = deps.readQueue();
      const stillFailing: QueuedWrite[] = [];
      for (const w of pending) {
        if (!(await send(token, w))) stillFailing.push(w);
      }
      deps.writeQueue(stillFailing);
    },
  };
}
