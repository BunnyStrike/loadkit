// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { BUNDLED_TRUST_FILE, deriveDesktopTrust, resolveCatalogConfigPath, serializeDesktopTrust } from './catalog-config';
import { configuredCatalog, readCatalogConfig } from './signed-catalog';

const here = fileURLToPath(new URL('.', import.meta.url));
const bundled = join(here, 'catalog-trust.production.json');
const source = join(here, '../../../../docs/hosting/catalog-release-public-config.production.json');

it('the committed production trust is exactly what the public release configuration derives', () => {
  const derived = deriveDesktopTrust(JSON.parse(readFileSync(source, 'utf8')));
  expect(readFileSync(bundled, 'utf8')).toBe(serializeDesktopTrust(derived));
  expect(derived).toMatchObject({ protocolVersion: 3, product: 'loadkit-readonly-catalog', environment: 'production',
    catalogOrigin: 'https://dl.getloadkit.com', releaseKeys: { 'loadkit-release-2026-10b': { role: 'release' } } });
});

it('the bundled file loads through the exact reader the app uses', () => {
  expect(readCatalogConfig(bundled).catalogOrigin).toBe('https://dl.getloadkit.com');
});

it('refuses to derive from a document without trust', () => {
  expect(() => deriveDesktopTrust({})).toThrow(/no trust/);
  expect(() => deriveDesktopTrust({ trust: { environment: 'production' } })).toThrow();
});

const resources = '/app/resources';
it('packaged builds default to the bundled production trust', () => {
  expect(resolveCatalogConfigPath({ env: undefined, isPackaged: true, resourcesPath: resources })).toBe(join(resources, BUNDLED_TRUST_FILE));
});
it('packaged builds ignore LOADKIT_CATALOG_CONFIG (and say so), whatever its value', () => {
  for (const env of ['/elsewhere/local.json', '']) {
    const warn = vi.fn();
    expect(resolveCatalogConfigPath({ env, isPackaged: true, resourcesPath: resources, warn })).toBe(join(resources, BUNDLED_TRUST_FILE));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('ignored');
  }
  const quiet = vi.fn();
  resolveCatalogConfigPath({ env: undefined, isPackaged: true, resourcesPath: resources, warn: quiet });
  expect(quiet).not.toHaveBeenCalled();
});
it('an unpackaged dev run still honours LOADKIT_CATALOG_CONFIG, even an empty value', () => {
  expect(resolveCatalogConfigPath({ env: '/elsewhere/local.json', isPackaged: false, resourcesPath: resources })).toBe('/elsewhere/local.json');
  // Even an empty value selects signed mode (and then fails closed), never another source.
  expect(resolveCatalogConfigPath({ env: '', isPackaged: false, resourcesPath: resources })).toBe('');
});
it('an unpackaged dev run keeps the legacy feed unless the variable is set', () => {
  expect(resolveCatalogConfigPath({ env: undefined, isPackaged: false, resourcesPath: resources })).toBeNull();
});

it('a packaged build whose bundled trust is missing or invalid is unavailable, with no seed, legacy or network fallback', async () => {
  const fetchSpy = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('network must not be used'); }) as typeof fetch;
  try {
    const seed = async () => { throw new Error('seed must not be used'); };
    const catalog = configuredCatalog('/nonexistent-user-data', join(resources, BUNDLED_TRUST_FILE), seed, () => {});
    const view = await catalog.read();
    expect(view.status).toMatchObject({ source: 'unavailable', errorCode: 'configuration', snapshotVerified: false });
    expect(view.games).toEqual([]);
    catalog.dispose();
  } finally { globalThis.fetch = fetchSpy; }
  expect(calls).toBe(0);
});
