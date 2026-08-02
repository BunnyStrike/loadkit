import { z } from 'zod';
import type { AppEntry } from '@shared/types';

// Mirrors ResolvedAsset in shared/types.ts (itself kept in lockstep with
// apps/loadkit-catalog/lib/asset-resolver.ts). Kind keys are validated loosely (any string, not
// an enum of AssetKind) so a future kind the backend starts emitting doesn't fail parsing —
// CoverArt only ever reads the kinds it knows how to render, so an unrecognized key is inert.
const resolvedAssetSchema = z.object({
  url: z.string().optional(),
  ref: z.string().optional(),
  source: z.string().optional(),
  anchor: z.string().optional(),
  motionUrl: z.string().optional(),
});

const entrySchema = z.object({
  id: z.string(), name: z.string(), url: z.string(),
  category: z.string(), subCategory: z.string().optional(),
  art: z.record(resolvedAssetSchema).optional().default({}),
  runnerType: z.enum(['web', 'flatpak', 'appimage', 'winget', 'exe', 'dmg', 'brew']).optional(),
  installSource: z.string().optional(),
  sha256: z.string().optional(),
});

export function parseCatalog(raw: unknown): AppEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AppEntry[] = [];
  for (const item of raw) {
    const parsed = entrySchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}
