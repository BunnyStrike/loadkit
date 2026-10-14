import { qualificationSchema } from '../../shared/recipe-qualification';

export interface QualificationFacts {
  store: string; appId: string; os: string; arch: string; launcher: string;
  runner: string; runnerVersion?: string;
}
type Recipe = { qualification?: unknown; riskClass: string; steps: { kind: string; target?: string; configPathRoot?: string; artifactDest?: string }[] };
export type QualificationResult = { ok: true } | { ok: false; reason: string };
export async function qualifyRecipe(recipe: Recipe, facts: QualificationFacts,
  fingerprint: (relativeFile: string) => Promise<string | { sha256: string; native: boolean } | null>): Promise<QualificationResult> {
  const fail = (reason: string): QualificationResult => ({ ok: false, reason });
  if (recipe.riskClass !== 'standard') return fail('This recipe requires manual review; automatic application is unavailable.');
  const parsed = qualificationSchema.safeParse(recipe.qualification);
  if (!parsed.success) return fail('This recipe has not been qualified for automatic application to your copy.');
  const profiles = parsed.data.profiles.filter(p => p.store === facts.store && p.appId === facts.appId &&
    p.os === facts.os && p.arch === facts.arch && p.launcher === facts.launcher);
  if (!profiles.length) return fail('No tested recipe profile matches this store, platform and launcher.');
  if (recipe.steps.some(s => (s.target?.startsWith('steam-') && facts.launcher !== 'steam') ||
    (s.target?.startsWith('heroic-') && facts.launcher !== 'heroic') ||
    (s.target?.startsWith('loadkit-') && facts.launcher !== 'loadkit')))
    return fail('The recipe settings target a different launcher.');
  const independent = recipe.steps.every(s => {
    // Launch settings configure Loadkit itself, not any particular runner build.
    if (s.target?.startsWith('loadkit-')) return true;
    if (s.target) return false;
    if (s.kind === 'config-edit') return s.configPathRoot === 'install-dir';
    if (s.kind === 'artifact') return !!s.artifactDest && !s.artifactDest.startsWith('<downloads>/');
    return s.kind === 'archive';
  });
  const runners = profiles.filter(p => p.runner === 'independent' ? independent :
    (p.runner === facts.runner || (p.runner === 'native' && facts.runner === 'unknown')) && (!p.runnerVersion || p.runnerVersion === facts.runnerVersion));
  if (!runners.length) return fail('The required runner and version have not been confirmed for this installation.');
  for (const profile of runners) {
    const file = await fingerprint(profile.executable);
    const hash = typeof file === 'string' ? file : file?.sha256;
    if (profile.runner === 'native' && facts.runner === 'unknown' && (typeof file !== 'object' || !file?.native)) continue;
    if (hash?.toLowerCase() === profile.sha256.toLowerCase()) return { ok: true };
  }
  return fail('The installed executable does not match a tested build. It may have been updated or patched.');
}
