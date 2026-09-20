import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { DependencyObservation } from './records';
import { digest, directory, regular } from './paths';
/** Metadata observation only: never claims to verify delegated runtime inventory. */
export async function observeSteamRuntime(protonRoot: string, dataRoot: string): Promise<DependencyObservation> {
  const unknown: DependencyObservation = { id: 'steam-runtime', status: 'unknown' };
  try {
    const manifestPath = join(protonRoot, 'toolmanifest.vdf'); await regular(manifestPath, 64 * 1024);
    const manifest = await readFile(manifestPath, 'utf8');
    const variants = [...manifest.matchAll(/"require_tool_appid"\s*"(\d+)"/g)];
    const variantsByApp: Record<string, string> = { '1628350': 'sniper', '1391110': 'soldier', '4183110': 'steamrt4' };
    if (variants.length !== 1 || !variantsByApp[variants[0][1]]) return unknown;
    const variant = variantsByApp[variants[0][1]], runtimeDirectory = { sniper: 'steamrt3', soldier: 'steamrt2', steamrt4: 'steamrt4' }[variant]!;
    const root = join(dataRoot, 'umu', runtimeDirectory); await directory(root);
    const platforms = (await readdir(root)).filter(name => name.startsWith(`${variant}_platform_`));
    if (platforms.length !== 1) return unknown;
    const platform = join(root, platforms[0]); await directory(platform);
    const versionsPath = join(root, 'VERSIONS.txt'); await regular(versionsPath, 64 * 1024);
    const versions = await readFile(versionsPath, 'utf8');
    const rows = versions.trim().split(/\r?\n/).map(line => line.split('\t'));
    const versionsFound = rows.filter(row => row[0] === variant && /^\d[\w.-]*$/.test(row[1] ?? ''));
    if (versionsFound.length !== 1 || platforms[0] !== `${variant}_platform_${versionsFound[0][1]}`) return unknown;
    return { id: 'steam-runtime', status: 'known', metadata: { variant, version: versionsFound[0][1],
      metadataDigest: digest(versions), toolmanifestDigest: digest(manifest) } };
  } catch { return unknown; }
}
