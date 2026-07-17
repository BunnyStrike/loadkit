import { describe, expect, it, vi } from 'vitest';
import { createTokenStore } from './token-store';

function fakeSafe() {
  // Reversible "encryption" stand-in: prefix the bytes so we can assert it was used.
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString().replace(/^enc:/, ''),
  };
}

function fakeFs() {
  const files = new Map<string, Buffer>();
  return {
    files,
    readFileSync: (p: string) => { const b = files.get(p); if (!b) throw new Error('ENOENT'); return b; },
    writeFileSync: (p: string, b: Buffer) => void files.set(p, b),
    existsSync: (p: string) => files.has(p),
    rmSync: (p: string) => void files.delete(p),
  };
}

describe('createTokenStore', () => {
  it('round-trips a token through safeStorage-encrypted bytes on disk', () => {
    const safe = fakeSafe(); const fs = fakeFs();
    const store = createTokenStore({ path: '/t/token.bin', safeStorage: safe, fs });
    expect(store.readToken()).toBeNull();
    store.writeToken('tok123');
    expect(fs.files.get('/t/token.bin')!.toString().startsWith('enc:')).toBe(true); // encrypted, not plaintext
    expect(store.readToken()).toBe('tok123');
    store.clearToken();
    expect(store.readToken()).toBeNull();
  });

  it('returns null (never throws) when encryption is unavailable', () => {
    const safe = { ...fakeSafe(), isEncryptionAvailable: () => false };
    const store = createTokenStore({ path: '/t/token.bin', safeStorage: safe, fs: fakeFs() });
    store.writeToken('tok');
    expect(store.readToken()).toBeNull();
  });
});
