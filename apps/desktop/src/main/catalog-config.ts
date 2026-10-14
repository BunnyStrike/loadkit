import { join } from 'node:path';
import { parseCacheTrustV3, type CacheTrustV3 } from '@rig/catalog/cache-v3';

/** File name of the production trust inside the packaged app's resources directory. */
export const BUNDLED_TRUST_FILE = 'catalog-trust.json';

/**
 * Which trust file the signed catalog loads, or null for the legacy unsigned feed.
 *  - LOADKIT_CATALOG_CONFIG, when set (even to a bad value), always wins: local testing, and an
 *    invalid value must surface as "unavailable", never silently select another source.
 *  - A packaged build otherwise ALWAYS uses the bundled production trust. A missing or damaged
 *    bundled file is a configuration failure of signed mode, not a reason to use the legacy feed.
 *  - An unpackaged (dev) run with no variable keeps the legacy feed.
 */
export function resolveCatalogConfigPath(input: { env: string | undefined; isPackaged: boolean; resourcesPath: string }): string | null {
  if (input.env !== undefined) return input.env;
  return input.isPackaged ? join(input.resourcesPath, BUNDLED_TRUST_FILE) : null;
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
