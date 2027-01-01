// Check 2: does the recipe read properly, do its steps agree with each other, do its links work.
import type { CatalogV2 } from '@rig/catalog/catalog-format-v2';

export type CatalogRecipe = CatalogV2['games'][number]['recipes'][number];
export interface Findings { problems: string[]; warnings: string[] }
export type LinkState = 'ok' | 'gone' | 'unconfirmed';

// Uppercase only: "todo" is an ordinary word in some game text, "TODO" is not.
const PLACEHOLDER = /\b(?:TODO|TBD|FIXME)\b|lorem ipsum/;
// Characters that make text read differently from what it is: controls, zero-width and direction overrides.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const LINK = /https?:\/\/[^\s<>"'`]+/g;

/** Every piece of text in the recipe with the name of the field it is in. */
function texts(value: unknown, at = ''): { at: string; text: string }[] {
  if (typeof value === 'string') return [{ at, text: value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => texts(v, `${at}[${i + 1}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => texts(v, at ? `${at}.${k}` : k));
  return [];
}

/** Links a person is sent to or is asked to trust. Download URLs are fetched by the files check instead. */
export function recipeLinks(recipe: CatalogRecipe): string[] {
  return [...new Set(texts({ ...recipe, downloads: [] }).flatMap(({ text }) => text.match(LINK) ?? []).map((url) => url.replace(/[.,;:!?)\]]+$/, '')))];
}

/** Two steps that set the same thing to different values: only the last would win. */
function settingOf(step: CatalogRecipe['steps'][number]): { key: string; value: string; name: string } | null {
  switch (step.kind) {
    case 'config-edit': return { key: `${step.kind}|${step.configPathRoot}|${step.configFile}|${step.configKey}`, value: step.configValue, name: `${step.configKey} in ${step.configFile}` };
    case 'game-setting': return { key: `${step.kind}|${step.settingMenuPath}|${step.settingOption}`, value: step.settingValue, name: step.settingOption };
    case 'deck-performance-setting': return { key: `${step.kind}|${step.deckSetting}`, value: step.deckValue, name: step.deckSetting };
    case 'firmware-setting': return { key: `${step.kind}|${step.firmwareSetting}`, value: step.firmwareValue, name: step.firmwareSetting };
    default: return null;
  }
}

export function lintRecipe(recipe: CatalogRecipe, links: ReadonlyMap<string, LinkState>, now: Date): Findings {
  const problems: string[] = [], warnings: string[] = [];
  for (const { at, text } of texts(recipe)) {
    if (PLACEHOLDER.test(text)) problems.push(`${at} still has placeholder text`);
    if (HIDDEN.test(text)) problems.push(`${at} contains hidden or control characters`);
  }
  // Product rule (see RecipeEntry in shared/types.ts): a recipe says what it does not fix before anyone follows it.
  if (!recipe.caveats.trim()) problems.push('caveats are empty: say what this does not fix or what can go wrong');

  const seenSteps = new Map<string, number>(), settings = new Map<string, { value: string; step: number }>();
  recipe.steps.forEach((step, i) => {
    const same = seenSteps.get(JSON.stringify(step));
    if (same !== undefined) problems.push(`step ${i + 1} repeats step ${same}`);
    else seenSteps.set(JSON.stringify(step), i + 1);
    const setting = settingOf(step);
    if (!setting) return;
    const earlier = settings.get(setting.key);
    if (earlier && earlier.value !== setting.value) problems.push(`steps ${earlier.step} and ${i + 1} set ${setting.name} to different values`);
    settings.set(setting.key, { value: setting.value, step: i + 1 });
  });

  // One day of slack: the record's date is a local calendar day.
  const latest = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  for (const row of recipe.verifiedOn) if (row.date > latest) problems.push(`the ${row.deviceClass} check is dated in the future (${row.date})`);
  for (const row of recipe.qualification?.profiles ?? []) if (row.checkedOn > latest) problems.push(`a tested build is dated in the future (${row.checkedOn})`);

  for (const url of recipeLinks(recipe)) {
    if (url.startsWith('http://')) warnings.push(`${url} is not an https link`);
    const state = links.get(url);
    if (state === 'gone') problems.push(`${url} no longer exists`);
    else if (state !== 'ok') warnings.push(`${url} could not be confirmed (the site refused or did not answer)`);
  }
  return { problems, warnings };
}
