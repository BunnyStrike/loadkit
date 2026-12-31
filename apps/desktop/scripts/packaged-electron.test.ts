// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { assertPackagedCatalogTrust, assertPackagedElectron, assertPackagedEngine, parsePlistBundleVersion, scanElectronVersions, readPackagedElectronVersion, stockElectronEnv } from './packaged-electron.mjs';

const dirWithVersion = (v: string) => { const d = mkdtempSync(join(tmpdir(), 'unpacked-')); writeFileSync(join(d, 'version'), `${v}\n`); return d; };

describe('assertPackagedElectron', () => {
  it('accepts the pinned version and rejects castLabs / missing versions', () => {
    expect(() => assertPackagedElectron([dirWithVersion('44.1.1')], '44.1.1')).not.toThrow();
    expect(() => assertPackagedElectron([dirWithVersion('33.2.1+wvcus')], '44.1.1')).toThrow(/33\.2\.1\+wvcus.*44\.1\.1/);
    expect(() => assertPackagedElectron([mkdtempSync(join(tmpdir(), 'empty-'))], '44.1.1')).toThrow(/could not read/);
    expect(() => assertPackagedElectron([], '44.1.1')).toThrow(/no unpacked/);
    expect(() => assertPackagedElectron([dirWithVersion('44.1.1')], undefined as unknown as string)).toThrow(/devDependencies\.electron/);
  });
  it('falls back to the version token inside the app executable', () => {
    const d = mkdtempSync(join(tmpdir(), 'unpacked-'));
    writeFileSync(join(d, 'Loadkit'), Buffer.concat([Buffer.alloc(21e6), Buffer.from('Electron/44.1.1\0')]));
    expect(readPackagedElectronVersion(d)).toBe('44.1.1');
    writeFileSync(join(d, 'Loadkit'), Buffer.concat([Buffer.alloc(21e6), Buffer.from('Electron/33.2.1+wvcus\0')]));
    expect(() => assertPackagedElectron([d], '44.1.1')).toThrow(/33\.2\.1\+wvcus/);
  });
  it('fails if any one of several apps is wrong', () => {
    expect(() => assertPackagedElectron([dirWithVersion('44.1.1'), dirWithVersion('33.2.1')], '44.1.1')).toThrow(/33\.2\.1/);
  });
  it('reads versions from the dist-root version file and the mac framework plist', () => {
    expect(readPackagedElectronVersion(dirWithVersion('44.1.1'))).toBe('44.1.1');
    expect(scanElectronVersions(Buffer.from('xx\0Chrome/1.0 Electron/44.1.1\0 Electron/44.1.1 Electron/33.2.1+wvcus\0'))).toEqual(['44.1.1', '33.2.1+wvcus']);
    expect(parsePlistBundleVersion('<dict><key>CFBundleShortVersionString</key><string>x</string><key>CFBundleVersion</key>\n<string>44.1.1</string></dict>')).toBe('44.1.1');
  });
});

describe('assertPackagedCatalogTrust', () => {
  const trust = readFileSync(new URL('../src/main/catalog-trust.production.json', import.meta.url));
  const unpacked = (bytes?: Buffer) => { const d = mkdtempSync(join(tmpdir(), 'unpacked-')); if (bytes) { mkdirSync(join(d, 'resources')); writeFileSync(join(d, 'resources/catalog-trust.json'), bytes); } return d; };
  const macApp = (bytes?: Buffer) => { const d = mkdtempSync(join(tmpdir(), 'mac-')); mkdirSync(join(d, 'Contents/Resources'), { recursive: true }); if (bytes) writeFileSync(join(d, 'Contents/Resources/catalog-trust.json'), bytes); return d; };

  it('accepts linux/win unpacked and mac apps carrying the exact production trust', () => {
    expect(() => assertPackagedCatalogTrust([unpacked(trust), macApp(trust)], trust)).not.toThrow();
  });
  it('rejects a missing trust file in either layout', () => {
    expect(() => assertPackagedCatalogTrust([unpacked()], trust)).toThrow(/missing/);
    expect(() => assertPackagedCatalogTrust([macApp()], trust)).toThrow(/Contents\/Resources\/catalog-trust\.json is missing/);
  });
  it('rejects a trust file whose bytes differ (even by a trailing byte)', () => {
    expect(() => assertPackagedCatalogTrust([unpacked(Buffer.concat([trust, Buffer.from('\n')]))], trust)).toThrow(/differs/);
    expect(() => assertPackagedCatalogTrust([macApp(Buffer.from('{}'))], trust)).toThrow(/differs/);
  });
  it('fails if any one of several apps is wrong, and for no apps', () => {
    expect(() => assertPackagedCatalogTrust([unpacked(trust), unpacked()], trust)).toThrow(/missing/);
    expect(() => assertPackagedCatalogTrust([], trust)).toThrow(/no unpacked/);
  });
  it('the CLI runs both assertions', () => {
    expect(readFileSync(new URL('./assert-packaged-electron.mjs', import.meta.url), 'utf8')).toContain('assertPackagedCatalogTrust(process.argv.slice(2), trust)');
  });
});

describe('stockElectronEnv', () => {
  it('drops every Electron download override and keeps the rest', () => {
    const env = stockElectronEnv({ PATH: '/bin', npm_config_electron_mirror: 'x', npm_config_electron_custom_version: '33.2.1+wvcus', npm_config_electron_use_remote_checksums: 'true', ELECTRON_MIRROR: 'y', ELECTRON_CUSTOM_VERSION: 'z', npm_config_registry: 'r' });
    expect(env).toEqual({ PATH: '/bin', npm_config_registry: 'r' });
  });
});

describe('pack scripts', () => {
  const appDir = new URL('../', import.meta.url);
  const read = (rel: string) => readFileSync(new URL(rel, appDir), 'utf8');
  const stripComments = (s: string) => s.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');

  it('never call electron-builder except through electron-builder-stock.mjs', () => {
    const pkg = JSON.parse(read('package.json')).scripts as Record<string, string>;
    for (const [name, cmd] of Object.entries(pkg)) {
      const direct = cmd.split('&&').map(s => s.trim()).filter(s => /\belectron-builder\b/.test(s) && !s.includes('electron-builder-stock.mjs'));
      expect(direct, `package.json script "${name}"`).toEqual([]);
    }
    const files = [...readdirSync(new URL('scripts/', appDir)).filter(f => /\.(sh|mjs|cjs|ts)$/.test(f) && f !== 'electron-builder-stock.mjs' && !f.endsWith('.test.ts')).map(f => `scripts/${f}`), 'Dockerfile.appimage'];
    for (const f of files) {
      const direct = stripComments(read(f)).split('\n').filter(l => /\belectron-builder\b/.test(l) && !l.includes('electron-builder-stock.mjs'));
      expect(direct, f).toEqual([]);
    }
  });
  it('every packaging entry point asserts the packaged Electron', () => {
    const pkg = JSON.parse(read('package.json')).scripts as Record<string, string>;
    for (const name of ['pack', 'pack:win']) expect(pkg[name], name).toContain('assert-packaged-electron.mjs');
    expect(read('scripts/pack-mac.sh')).toContain('assert-packaged-electron.mjs');
    expect(read('scripts/pack-mac-ci.sh')).toContain('assert-packaged-electron.mjs');
    expect(read('scripts/pack-linux.sh')).toContain('assert-packaged-electron.mjs');
    expect(read('Dockerfile.appimage')).toContain('assert-packaged-electron.mjs');
  });
  it('the wrapper strips the overrides and no castLabs .npmrc pin is back', () => {
    expect(read('scripts/electron-builder-stock.mjs')).toContain('stockElectronEnv(process.env)');
    expect(existsSync(new URL('.npmrc', appDir))).toBe(false);
  });
});

describe('assertPackagedEngine', () => {
  const linuxApp = (mode?: number) => {
    const d = join(mkdtempSync(join(tmpdir(), 'engine-')), 'linux-unpacked');
    mkdirSync(join(d, 'resources/engine'), { recursive: true });
    if (mode !== undefined) writeFileSync(join(d, 'resources/engine/loadkit-engine'), '', { mode });
    return d;
  };
  it('wants an executable engine in a Linux app, and nothing in a Mac one', () => {
    expect(() => assertPackagedEngine([linuxApp(0o755)])).not.toThrow();
    expect(() => assertPackagedEngine([linuxApp()])).toThrow(/missing/);
    expect(() => assertPackagedEngine([linuxApp(0o644)])).toThrow(/not executable/);
    expect(() => assertPackagedEngine(['/release/mac/Loadkit.app'])).not.toThrow();
  });
});
