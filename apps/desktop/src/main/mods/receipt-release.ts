import type { ModRelease } from '../../shared/mods';
import type { ModReceipt } from '../apply/mod-ledger';

/** What Loadkit 0.1.57 knew about the only mod it could install. Its receipts name the release but hold no details
 *  of it, and a first run after updating may have no mods catalog to ask (offline, or nothing signed yet), so this
 *  is what lets that install keep playing. Nothing newer is added here: newer receipts carry their own snapshot. */
const RELEASES_BEFORE_SNAPSHOTS: Record<string, Pick<ModRelease, 'title' | 'sourceUrl' | 'display' | 'input' | 'tested'> & { sha256: string }> = {
  'rtsl-trilogy-steamfix-1a3e45ba': {
    title: 'They Hunger',
    sourceUrl: 'https://www.runthinkshootlive.com/posts/they-hunger/',
    sha256: '1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1',
    display: { aspect: '4:3', maxHeight: 1080, restoreAfterExit: true },
    input: 'keyboard-mouse',
    // What the catalog says of it too, so an offline 0.1.57 install stays tested on Proton 11.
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
  },
};

/** Loadkit adds `-game <folder>` itself. Snapshots saved while it was still part of the arguments are read without it. */
function extraArgs(args: string[], folder: string): string[] {
  return args[0] === '-game' && args[1]?.toLowerCase() === folder.toLowerCase() ? args.slice(2) : args;
}

/**
 * The release an installed mod was made from, as far as its receipt says, for a mod the signed catalog no longer
 * lists. It carries enough to play and remove the mod. It cannot be downloaded or updated: those need the catalog.
 */
export function releaseFromReceipt(receipt: ModReceipt): ModRelease {
  const snapshot = receipt.snapshot;
  const legacy = snapshot ? undefined : RELEASES_BEFORE_SNAPSHOTS[receipt.releaseId];
  return {
    modId: receipt.modId,
    releaseId: receipt.releaseId,
    title: snapshot?.title ?? legacy?.title ?? receipt.modId,
    archive: { format: '7z', bytes: 0, sha256: snapshot?.archiveSha256 ?? legacy?.sha256 ?? '0'.repeat(64) },
    sourceUrl: snapshot?.sourceUrl ?? legacy?.sourceUrl ?? '',
    downloadUrl: '',
    root: receipt.folder,
    content: { os: 'windows', arch: 'x86' },
    launchArgs: snapshot ? extraArgs(snapshot.launchArgs, receipt.folder) : [],
    ...((snapshot?.display ?? legacy?.display) ? { display: snapshot?.display ?? legacy?.display } : {}),
    ...((snapshot?.input ?? legacy?.input) ? { input: snapshot?.input ?? legacy?.input } : {}),
    mutablePaths: snapshot?.mutablePaths ?? [],
    ignore: [],
    maxFiles: 0,
    maxBytes: 0,
    unpack: { kind: 'none' },
    tested: legacy?.tested ?? [],
    artwork: {},
  };
}
