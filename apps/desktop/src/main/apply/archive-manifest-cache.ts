import { dirname, join, relative, resolve, sep } from 'node:path';
import type { AppliedOutput } from './types';

interface CacheFs {
  existsSync(path: string): boolean;
  readFileSync(path: string): Buffer;
  writeFileSync(path: string, data: Buffer | string): void;
  mkdirSync(path: string, options?: { recursive?: boolean }): void;
}

export interface ArchiveManifestCacheDeps { userDataDir: string; fs: CacheFs }
interface CacheFile { version: 1; files: { path: string; size: number; sha256: string }[] }

const validSha = (value: string) => /^[a-f0-9]{64}$/i.test(value);
const cachePath = (sha256: string, deps: ArchiveManifestCacheDeps) =>
  join(deps.userDataDir, 'loadkit', 'recipe-manifests', `${sha256.toLowerCase()}.json`);

function safeOutput(baseDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.startsWith('..') || relativePath.includes(`..${sep}`)) return null;
  const base = resolve(baseDir);
  const output = resolve(join(base, relativePath));
  return output.startsWith(base + sep) ? output : null;
}

export function readArchiveManifestCache(
  artifactSha: string,
  targetPath: string,
  deps: ArchiveManifestCacheDeps,
): AppliedOutput[] | null {
  if (!validSha(artifactSha)) return null;
  const path = cachePath(artifactSha, deps);
  if (!deps.fs.existsSync(path)) return null;
  try {
    const parsed = JSON.parse(deps.fs.readFileSync(path).toString()) as Partial<CacheFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.files) || parsed.files.length === 0) return null;
    const outputs: AppliedOutput[] = [];
    for (const file of parsed.files) {
      if (!file || typeof file.path !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0 || !validSha(file.sha256)) return null;
      const output = safeOutput(targetPath, file.path);
      if (!output) return null;
      outputs.push({ path: output, size: file.size, sha256: file.sha256.toLowerCase() });
    }
    return outputs;
  } catch {
    return null;
  }
}

export function writeArchiveManifestCache(
  artifactSha: string,
  targetPath: string,
  outputs: AppliedOutput[],
  deps: ArchiveManifestCacheDeps,
): void {
  if (!validSha(artifactSha) || outputs.length === 0) return;
  const base = resolve(targetPath);
  const files: CacheFile['files'] = [];
  for (const output of outputs) {
    const rel = relative(base, resolve(output.path));
    if (!safeOutput(base, rel) || !Number.isSafeInteger(output.size) || output.size < 0 || !validSha(output.sha256)) return;
    files.push({ path: rel, size: output.size, sha256: output.sha256.toLowerCase() });
  }
  const path = cachePath(artifactSha, deps);
  deps.fs.mkdirSync(dirname(path), { recursive: true });
  deps.fs.writeFileSync(path, JSON.stringify({ version: 1, files } satisfies CacheFile));
}
