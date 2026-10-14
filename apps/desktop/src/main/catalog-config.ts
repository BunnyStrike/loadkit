import { join } from 'node:path';
import { parseCacheTrustV3, type CacheTrustV3 } from '@rig/catalog/cache-v3';

/** File name of the production trust inside the packaged app's resources directory. */
export const BUNDLED_TRUST_FILE = 'catalog-trust.json';

/**
 * Which trust file the signed catalog loads, or null for the legacy unsigned feed.
 *  - A packaged build ALWAYS uses the bundled production trust and IGNORES LOADKIT_CATALOG_CONFIG:
 *    an environment variable must never be able to repoint a shipped app's trust root (`warn` is
 *    told when one was set). A missing or damaged bundled file is a configuration failure of
 *    signed mode, not a reason to use the legacy feed.
 *  - An unpackaged (dev) run uses LOADKIT_CATALOG_CONFIG when set (even to a bad value: an invalid
 *    value must surface as "unavailable", never silently select another source); without it, the
 *    legacy feed.
 */
export function resolveCatalogConfigPath(input: { env: string | undefined; isPackaged: boolean; resourcesPath: string; warn?: (message: string) => void }): string | null {
  if (input.isPackaged) {
    if (input.env !== undefined) input.warn?.('LOADKIT_CATALOG_CONFIG is ignored in packaged builds; using the bundled catalog trust.');
    return join(input.resourcesPath, BUNDLED_TRUST_FILE);
  }
  return input.env ?? null;
}

/** The desktop trust file derived from docs/hosting/catalog-release-public-config.production.json:
 *  the nested `trust` object flattened with the protocol and product the cache requires. The
 *  policy authority in that document is carried by the signed approvals themselves, not by the
 *  desktop's trust. Validated with the cache's own parser, so a bad source throws here. */
export function deriveDesktopTrust(publicConfig: unknown): CacheTrustV3 {
  const trust = (publicConfig as { trust?: unknown } | null)?.trust;
  if (!trust || typeof trust !== 'object') throw new Error('Public catalog configuration has no trust object.');
  return parseCacheTrustV3(JSON.stringify({ protocolVersion: 3, product: 'loadkit-readonly-catalog', ...trust }));
}

export const serializeDesktopTrust = (trust: CacheTrustV3): string => `${JSON.stringify(trust, null, 2)}\n`;
