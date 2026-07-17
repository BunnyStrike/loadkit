export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

export interface FsLike {
  readFileSync(p: string): Buffer;
  writeFileSync(p: string, b: Buffer): void;
  existsSync(p: string): boolean;
  rmSync(p: string): void;
}

export interface TokenStore {
  readToken(): string | null;
  writeToken(t: string): void;
  clearToken(): void;
}

/** Persist the session token as safeStorage-encrypted bytes. Never throws; if the OS
 *  keychain is unavailable we refuse to store a token in the clear (readToken → null). */
export function createTokenStore(deps: { path: string; safeStorage: SafeStorageLike; fs: FsLike }): TokenStore {
  const { path, safeStorage, fs } = deps;
  return {
    readToken() {
      try {
        if (!safeStorage.isEncryptionAvailable() || !fs.existsSync(path)) return null;
        return safeStorage.decryptString(fs.readFileSync(path));
      } catch {
        return null;
      }
    },
    writeToken(t) {
      try {
        if (!safeStorage.isEncryptionAvailable()) return;
        fs.writeFileSync(path, safeStorage.encryptString(t));
      } catch {
        /* ignore — a lost token just means the user signs in again */
      }
    },
    clearToken() {
      try {
        if (fs.existsSync(path)) fs.rmSync(path);
      } catch {
        /* ignore */
      }
    },
  };
}

export interface JsonFileStore<T> {
  read(): T | null;
  write(v: T): void;
}

/** Plain JSON on disk for non-secret state (library cache, write queue). Never throws. */
export function createJsonFileStore<T>(deps: { path: string; fs: FsLike }): JsonFileStore<T> {
  const { path, fs } = deps;
  return {
    read() {
      try {
        return fs.existsSync(path) ? (JSON.parse(fs.readFileSync(path).toString()) as T) : null;
      } catch {
        return null;
      }
    },
    write(v) {
      try {
        fs.writeFileSync(path, Buffer.from(JSON.stringify(v)));
      } catch {
        /* ignore */
      }
    },
  };
}
