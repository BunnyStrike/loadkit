import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OriginDownloadV2 } from '@rig/catalog/catalog-format-v2';
import { downloadVerifiedOrigin, OriginDownloadError } from './origin-download';

const BYTES = Buffer.from('origin bytes the operator signed');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const pin = { id: '11111111-1111-4111-8111-111111111111', revision: 1 };
const descriptor = (over: Partial<OriginDownloadV2> = {}): OriginDownloadV2 => ({
  kind: 'origin', artifact: pin, originUrl: 'https://github.com/o/r/releases/download/v1/tool.zip', sha256: sha(BYTES), ...over,
});
const streamOf = (chunks: Buffer[]) => new ReadableStream<Uint8Array>({
  start(controller) { for (const c of chunks) controller.enqueue(new Uint8Array(c)); controller.close(); },
});
const respond = (chunks: Buffer[], init: ResponseInit = {}) => vi.fn(async () => new Response(streamOf(chunks), { status: 200, ...init }));

let dir: string, target: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'origin-dl-')); target = join(dir, 'tool.zip'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const leftovers = () => readdirSync(dir);

describe('downloadVerifiedOrigin', () => {
  it('publishes a download whose sha256 matches, streamed in several chunks', async () => {
    const fetchHttps = respond([BYTES.subarray(0, 10), BYTES.subarray(10)]);
    const result = await downloadVerifiedOrigin(descriptor(), target, { fetchHttps });
    expect(result).toEqual({ path: target, byteLength: BYTES.length, sha256: sha(BYTES) });
    expect(readFileSync(target)).toEqual(BYTES);
    expect(leftovers()).toEqual(['tool.zip']);
    expect(fetchHttps).toHaveBeenCalledWith('https://github.com/o/r/releases/download/v1/tool.zip', 600_000, undefined);
  });

  it('accepts a matching pinned byteLength', async () => {
    await downloadVerifiedOrigin(descriptor({ byteLength: BYTES.length }), target, { fetchHttps: respond([BYTES]) });
    expect(existsSync(target)).toBe(true);
  });

  it('rejects a sha256 mismatch and leaves nothing on disk', async () => {
    const tampered = Buffer.from('tampered bytes of the very same length!');
    await expect(downloadVerifiedOrigin(descriptor(), target, { fetchHttps: respond([tampered]) }))
      .rejects.toMatchObject({ code: 'hash-mismatch' });
    expect(leftovers()).toEqual([]);
  });

  it('does not replace an existing file when the new bytes do not match', async () => {
    await downloadVerifiedOrigin(descriptor(), target, { fetchHttps: respond([BYTES]) });
    await expect(downloadVerifiedOrigin(descriptor(), target, { fetchHttps: respond([Buffer.from('evil')]) }))
      .rejects.toBeInstanceOf(OriginDownloadError);
    expect(readFileSync(target)).toEqual(BYTES);
    expect(leftovers()).toEqual(['tool.zip']);
  });

  it('rejects a pinned size mismatch even when the hash would match', async () => {
    await expect(downloadVerifiedOrigin(descriptor({ byteLength: BYTES.length + 1 }), target, { fetchHttps: respond([BYTES]) }))
      .rejects.toMatchObject({ code: expect.stringMatching(/size-mismatch|too-large/) });
    expect(leftovers()).toEqual([]);
  });

  it('rejects a body that outgrows the cap while streaming, without a content-length hint', async () => {
    const big = Buffer.alloc(40, 1);
    await expect(downloadVerifiedOrigin(descriptor({ sha256: sha(big) }), target, { fetchHttps: respond([big.subarray(0, 20), big.subarray(20)]), maxBytes: 30 }))
      .rejects.toMatchObject({ code: 'too-large' });
    expect(leftovers()).toEqual([]);
  });

  it('rejects early on an oversize content-length and on a pinned length smaller than the body', async () => {
    await expect(downloadVerifiedOrigin(descriptor(), target, {
      fetchHttps: respond([BYTES], { headers: { 'content-length': '999999' } }), maxBytes: 100,
    })).rejects.toMatchObject({ code: 'too-large' });
    await expect(downloadVerifiedOrigin(descriptor({ byteLength: 4 }), target, { fetchHttps: respond([BYTES]) }))
      .rejects.toMatchObject({ code: 'too-large' });
    expect(leftovers()).toEqual([]);
  });

  it('refuses a non-https descriptor without ever fetching', async () => {
    const fetchHttps = respond([BYTES]);
    await expect(downloadVerifiedOrigin(descriptor({ originUrl: 'http://github.com/x.zip' }), target, { fetchHttps }))
      .rejects.toMatchObject({ code: 'invalid-descriptor' });
    await expect(downloadVerifiedOrigin(descriptor({ originUrl: 'https://u:p@github.com/x.zip' }), target, { fetchHttps }))
      .rejects.toMatchObject({ code: 'invalid-descriptor' });
    expect(fetchHttps).not.toHaveBeenCalled();
    expect(leftovers()).toEqual([]);
  });

  it('refuses a response that ended on a non-https URL even if the hash matches', async () => {
    const fetchHttps = vi.fn(async () => {
      const res = new Response(streamOf([BYTES]), { status: 200 });
      Object.defineProperty(res, 'url', { value: 'http://mirror.example/tool.zip' });
      return res;
    });
    await expect(downloadVerifiedOrigin(descriptor(), target, { fetchHttps }))
      .rejects.toMatchObject({ code: 'not-https' });
    expect(leftovers()).toEqual([]);
  });

  it('fails closed on http errors, network errors and a stream that dies midway', async () => {
    await expect(downloadVerifiedOrigin(descriptor(), target, { fetchHttps: vi.fn(async () => new Response('no', { status: 404 })) }))
      .rejects.toMatchObject({ code: 'http-status' });
    await expect(downloadVerifiedOrigin(descriptor(), target, { fetchHttps: vi.fn(async () => { throw new Error('refusing a non-https hop'); }) }))
      .rejects.toMatchObject({ code: 'network' });
    const dying = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(BYTES.subarray(0, 5))); },
      pull() { throw new Error('connection reset'); },
    });
    await expect(downloadVerifiedOrigin(descriptor(), target, { fetchHttps: vi.fn(async () => new Response(dying)) }))
      .rejects.toMatchObject({ code: 'network' });
    expect(leftovers()).toEqual([]);
  });

  it('cancels the response body when the temp file cannot be opened, and keeps a pre-existing temp file', async () => {
    const tempName = '.fixed.part';
    writeFileSync(join(dir, tempName), 'someone else');
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(BYTES)); }, cancel });
    await expect(downloadVerifiedOrigin(descriptor(), target, { fetchHttps: vi.fn(async () => new Response(body)), tempName }))
      .rejects.toThrow();
    expect(cancel).toHaveBeenCalled();
    expect(readFileSync(join(dir, tempName), 'utf8')).toBe('someone else');
  });

  it('cancels the reader on a hash mismatch before the stream is drained, and on write failure', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(Buffer.alloc(40, 1))); },
      pull(c) { c.enqueue(new Uint8Array(Buffer.alloc(40, 1))); },
      cancel,
    });
    await expect(downloadVerifiedOrigin(descriptor({ sha256: sha(BYTES) }), target, { fetchHttps: vi.fn(async () => new Response(body)), maxBytes: 50 }))
      .rejects.toMatchObject({ code: 'too-large' });
    expect(cancel).toHaveBeenCalled();
    // Unwritable destination directory: open fails after the response arrived.
    const cancel2 = vi.fn();
    const body2 = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(BYTES)); }, cancel: cancel2 });
    await expect(downloadVerifiedOrigin(descriptor(), join(dir, 'missing', 'tool.zip'), { fetchHttps: vi.fn(async () => new Response(body2)) }))
      .rejects.toThrow();
    expect(cancel2).toHaveBeenCalled();
  });
});
