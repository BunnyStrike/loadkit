import type { LimiterPlan } from '../../shared/bench-types';

// Reads the recipe fields Press Play's confirm sheet needs, without a YAML dependency: the
// top-level `kind`, the recipe's `limiters.game_settings` map and `platforms.linux.run_mode`. rigbench is the real
// parser and executor; this only previews its plan, and fails closed (nothing to lift) on
// anything it doesn't recognise. Recipes are rigbench's own YAML, indented with spaces.

export const NOT_SUPPORTED = 'not supported on this system yet';
/** rigbench applies --uncap only to `kind: standalone_benchmark` recipes (gamerun warns and runs
 *  capped for any other kind), so the plan never promises a lift for one. */
export const NOT_SUPPORTED_FOR_KIND = 'not supported for this benchmark yet';
const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
const indentOf = (l: string) => l.length - l.trimStart().length;

export function readRecipeLimiters(recipeBody: string): { kind: string | null; gameSettings: Record<string, string>; linuxRunMode: string | null } {
  const gameSettings: Record<string, string> = {};
  let linuxRunMode: string | null = null;
  let kind: string | null = null;
  try {
    const lines = recipeBody.split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, '')).filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#'));
    const path: { key: string; indent: number }[] = [];
    for (const line of lines) {
      const indent = indentOf(line);
      while (path.length && path[path.length - 1].indent >= indent) path.pop();
      const m = line.trim().match(/^("[^"]*"|'[^']*'|[^:]+):\s*(.*)$/);
      if (!m) continue;
      const key = unquote(m[1]);
      const value = m[2];
      const at = path.map((p) => p.key).join('.');
      if (value === '') { path.push({ key, indent }); continue; }
      if (at === '' && key === 'kind') kind = unquote(value);
      if (at === 'limiters.game_settings') gameSettings[key] = unquote(value);
      if (at === 'platforms.linux' && key === 'run_mode') linuxRunMode = unquote(value);
    }
  } catch {
    return { kind: null, gameSettings: {}, linuxRunMode: null };
  }
  return { kind, gameSettings, linuxRunMode };
}

export function planLimiters(recipeBody: string, platform: { os: string; session: 'game' | 'desktop' }): LimiterPlan {
  const { kind, gameSettings, linuxRunMode } = readRecipeLimiters(recipeBody);
  const supported = platform.os === 'linux' && platform.session === 'game';
  const plan: LimiterPlan = { lift: [], cannot: [] };
  const gameKeys = Object.keys(gameSettings).sort();
  const refusal = kind !== 'standalone_benchmark' ? NOT_SUPPORTED_FOR_KIND : !supported ? NOT_SUPPORTED : null;
  if (refusal) {
    plan.cannot.push({ layer: 'game', reason: refusal });
    if (linuxRunMode === 'proton') plan.cannot.push({ layer: 'proton', reason: refusal });
    return plan;
  }
  if (gameKeys.length > 0) for (const k of gameKeys) plan.lift.push({ layer: 'game', label: k });
  else plan.cannot.push({ layer: 'game', reason: 'This benchmark doesn’t say how to turn off the game’s own frame limit.' });
  if (linuxRunMode === 'proton') plan.lift.push({ layer: 'proton', label: 'Proton vsync override' });
  return plan;
}
