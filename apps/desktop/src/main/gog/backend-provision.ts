import { ensurePinnedBackend } from '../game-install/backend-provision';
import type { GogBackendArtifact } from './downloader';
type Fetch = Parameters<typeof ensurePinnedBackend>[3];
/** Unchanged GOG contract: the gogdl file name and its GOG-specific error text. */
export async function ensureGogBackend(root: string, artifact: { revision: string; version: string; sha256: string; url: string },
  fetcher?: Fetch): Promise<GogBackendArtifact> {
  if (!/^[a-f0-9]{40}$/.test(artifact.revision)) throw new Error('The GOG download backend is not qualified.');
  try {
    const { path, sha256, revision } = await ensurePinnedBackend(root, artifact, 'gogdl', fetcher);
    return { executable: path, sha256, revision };
  } catch (error) {
    throw new Error((error as Error).message.replace('download component', 'GOG download backend'));
  }
}
