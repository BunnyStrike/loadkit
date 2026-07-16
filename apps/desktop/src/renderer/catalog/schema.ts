import { z } from 'zod';
import type { AppEntry } from '@shared/types';

const entrySchema = z.object({
  id: z.string(), name: z.string(), url: z.string(),
  coverUrl: z.string(), category: z.string(), subCategory: z.string().optional(),
  heroUrl: z.string().optional(),
  logoUrl: z.string().optional(),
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
