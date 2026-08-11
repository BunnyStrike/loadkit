import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { LOADKIT_ART } from './self-art';

// PNG stores width/height as big-endian uint32 at byte offsets 16 and 20.
function pngSize(path: string): { w: number; h: number } {
  const buf = readFileSync(path);
  expect(buf.subarray(1, 4).toString()).toBe('PNG');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

const rendererDir = join(__dirname, '../../renderer');

describe('bundled Steam artwork', () => {
  it('has a file on disk for every slot the ArtMap declares', () => {
    for (const [kind, asset] of Object.entries(LOADKIT_ART)) {
      expect(asset?.url, `${kind} has no url`).toBeTruthy();
      const path = join(rendererDir, asset!.url!);
      expect(existsSync(path), `${kind}: missing ${asset!.url}`).toBe(true);
    }
  });

  it('ships the exact slot dimensions Steam expects', () => {
    const expected: Record<string, [number, number]> = {
      'steamart/cover.png': [600, 900],
      'steamart/capsule.png': [920, 430],
      'steamart/hero.png': [1920, 620],
      'steamart/icon.png': [256, 256],
    };
    for (const [rel, [w, h]] of Object.entries(expected)) {
      expect(pngSize(join(rendererDir, rel)), rel).toEqual({ w, h });
    }
  });

  it('uses relative urls so fetchBuf reads them from resources, never the network', () => {
    for (const asset of Object.values(LOADKIT_ART)) {
      expect(asset!.url!).not.toMatch(/^https?:\/\//i);
    }
  });
});
