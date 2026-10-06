import { describe, expect, it, vi } from 'vitest';
import { createRecipeFetch, RECIPE_DOWNLOAD_TIMEOUT_MS } from './recipe-fetch';

const response = (body: string, over: Partial<{ ok: boolean; status: number; url: string }> = {}) => ({
  ok: true, status: 200, url: 'https://cdn.example/p.zip', ...over,
  arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer,
});

describe('createRecipeFetch', () => {
  // A stalled CDN used to hold Play for minutes: the download had no deadline at all.
  it('bounds every download with a timeout signal', async () => {
    const fetchImpl = vi.fn(async () => response('bytes'));
    await createRecipeFetch(fetchImpl)('https://cdn.example/p.zip');
    expect(fetchImpl).toHaveBeenCalledWith('https://cdn.example/p.zip', { signal: expect.any(AbortSignal) });
    expect(RECIPE_DOWNLOAD_TIMEOUT_MS).toBe(120_000);
  });

  // The old session cache kept every artifact's bytes in memory, keyed by URL alone, so a file
  // replaced on the server kept failing its hash until Loadkit restarted.
  it('keeps no bytes between downloads: each call fetches again', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response('old'))
      .mockResolvedValueOnce(response('new'));
    const recipeFetch = createRecipeFetch(fetchImpl);
    const first = Buffer.from(await (await recipeFetch('https://cdn.example/p.zip')).arrayBuffer()).toString();
    const second = Buffer.from(await (await recipeFetch('https://cdn.example/p.zip')).arrayBuffer()).toString();
    expect([first, second]).toEqual(['old', 'new']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('passes through the final URL and status the https and hash checks rely on', async () => {
    const fetchImpl = vi.fn(async () => response('x', { ok: false, status: 404, url: 'https://mirror.example/p.zip' }));
    const result = await createRecipeFetch(fetchImpl)('https://cdn.example/p.zip');
    expect(result).toMatchObject({ ok: false, status: 404, url: 'https://mirror.example/p.zip' });
  });
});
