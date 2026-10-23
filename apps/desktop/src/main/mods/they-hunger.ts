import type { ModRelease } from '../../shared/mods';
/** Actual RTSL bytes inspected 2026-10-07. This is provenance, not a gameplay qualification. */
export const THEY_HUNGER: ModRelease = {
  modId: 'they-hunger',
  releaseId: 'rtsl-trilogy-steamfix-1a3e45ba',
  recipeId: 'loadkit:they-hunger',
  archive: {
    format: '7z',
    bytes: 47437198,
    sha256: '1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1',
  },
  sourceUrl: 'https://www.runthinkshootlive.com/posts/they-hunger/',
  downloadUrl: 'https://files.runthinkshootlive.com/half-life-1/hl1-sp-they-hunger-with-steamfix.7z',
  root: 'Hunger',
  content: { os: 'windows', arch: 'x86' },
  // Its 2006 menu art is 4:3 and is cropped top and bottom at 16:9 (James's Steam Machine, 2026-10-22):
  // 1440x1080 on a 4K TV, 1066x800 on a Steam Deck.
  display: { aspect: '4:3', maxHeight: 1080 },
  // Its 2006 client code has no analog movement and reads the pad's axes crossed under Proton; Steam
  // Input layouts didn't rescue it either (Steam Machine, 2026-10-23).
  input: 'keyboard-mouse',
};

/** The Proton that Loadkit sets up and qualifies for They Hunger on SteamOS. Name and app ID come from
 *  Steam's own compatibility-tool manifest (app 891390, "Proton 11.0-2"), read on James's Steam Machine
 *  on 2026-10-22; never inferred from a folder name. */
export const THEY_HUNGER_PROTON = { name: 'proton_11', appId: '4628710' } as const;
