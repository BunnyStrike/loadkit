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

// Mirrors AppSource in shared/types.ts. `runnerType` is a plain string, not an enum, for the
// same reason AppSource's own comment gives: it's wire data checked against the runner registry
// at dispatch time, not something this parser should reject a whole entry over just because the
// backend started emitting a runner this build doesn't know yet.
const sourceSchema = z.object({
  platform: z.enum(['linux', 'win32', 'darwin']),
  runnerType: z.string(),
  installSource: z.string(),
  sha256: z.string().optional(),
  launchTarget: z.string().optional(),
});

// Task 7 removed the feed's legacy top-level runnerType/installSource/sha256 fields — every
// install source now arrives in `sources[]`. Without a `sources` entry here, zod's default
// object-schema behavior (strip unknown keys) would silently DROP `sources` off every parsed
// entry, and the whole install path (installer dispatch, Steam shortcuts, the Detail screen)
// would go dark for every app despite the feed sending correct data.
const entrySchema = z.object({
  id: z.string(), name: z.string(), url: z.string(),
  category: z.string(), subCategory: z.string().optional(),
  art: z.record(z.string(), resolvedAssetSchema).optional().default({}),
  sources: z.array(sourceSchema).optional(),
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
