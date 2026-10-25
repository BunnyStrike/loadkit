import type { ModRelease } from '../../../shared/mods';
/** Test data only. Production gets this release from the signed mods catalog.
 *  Actual RTSL bytes inspected 2026-10-07. This is provenance, not a gameplay qualification. */
export const THEY_HUNGER: ModRelease = {
  modId: 'they-hunger',
  releaseId: 'rtsl-trilogy-steamfix-1a3e45ba',
  title: 'They Hunger',
  archive: {
    format: '7z',
    bytes: 47437198,
    sha256: '1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1',
  },
  sourceUrl: 'https://www.runthinkshootlive.com/posts/they-hunger/',
  downloadUrl: 'https://files.runthinkshootlive.com/half-life-1/hl1-sp-they-hunger-with-steamfix.7z',
  root: 'Hunger',
  content: { os: 'windows', arch: 'x86' },
  // Loadkit adds `-game Hunger` itself; these are extra arguments only.
  launchArgs: [],
  // Its 2006 menu art is 4:3 and is cropped top and bottom at 16:9 (James's Steam Machine, 2026-10-22):
  // 1440x1080 on a 4K TV, 1066x800 on a Steam Deck.
  display: { aspect: '4:3', maxHeight: 1080, restoreAfterExit: true },
  // Its 2006 client code has no analog movement and reads the pad's axes crossed under Proton; Steam
  // Input layouts didn't rescue it either (Steam Machine, 2026-10-23).
  input: 'keyboard-mouse',
  // What the game writes in its own folder: its settings, saves and the player's spray. They stay the player's through update and remove.
  mutablePaths: ['config.cfg', 'SAVE/', 'custom.hpk'],
  // The distributor's readme sits beside the mod folder in the archive and is never installed.
  ignore: ['planetphillip.com.readme.txt'],
  maxFiles: 2000,
  maxBytes: 512 * 1024 * 1024,
  unpack: { kind: 'none' },
  tested: [
    {
      platform: 'steamos',
      archiveSha256: '1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1',
      engineSha256: 'be7c061a2d36a3517c98412a06642f98985ab746e3d65c8d105d25b6ac77369c',
      baseBuildId: '15961492',
      proton: { name: 'proton_11', appId: '4628710' },
      testedAt: '2026-10-22',
      evidenceId: 'steamos-proton11-hl15961492-2026-10-22',
    },
  ],
  artwork: {},
};
