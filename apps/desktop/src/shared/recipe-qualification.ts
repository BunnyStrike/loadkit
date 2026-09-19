import { z } from 'zod';

const relativeFile = z.string().min(1).max(512).refine(p =>
  !p.startsWith('/') && !/[\\:\x00]/.test(p) && p.split('/').every(part => part !== '' && part !== '.' && part !== '..'));
export const qualificationSchema = z.object({
  version: z.literal(1),
  profiles: z.array(z.object({
    store: z.enum(['steam', 'epic', 'gog', 'battlenet']),
    appId: z.string().min(1).max(200),
    os: z.enum(['windows', 'macos', 'linux']),
    arch: z.enum(['x64', 'arm64']),
    launcher: z.enum(['steam', 'heroic', 'battlenet', 'loadkit']),
    runner: z.enum(['native', 'wine', 'proton', 'independent']),
    runnerVersion: z.string().min(1).max(200).optional(),
    executable: relativeFile,
    sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
    checkedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    evidence: z.string().url().refine(url => url.startsWith('https://')),
    observed: z.string().trim().min(1).max(2000),
  }).strict().refine(p => !['wine', 'proton'].includes(p.runner) || !!p.runnerVersion,
    'Wine/Proton profiles require an exact runnerVersion')).min(1).max(100),
}).strict();
export type RecipeQualification = z.infer<typeof qualificationSchema>;
