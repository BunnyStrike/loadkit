// Pure helpers shared by the pack guards (and unit-tested in packaged-electron.test.ts).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

/** Env that makes @electron/get fetch a custom Electron (an .npmrc mirror pin exports these). */
export const ELECTRON_DOWNLOAD_OVERRIDES = [
  'npm_config_electron_mirror',
  'npm_config_electron_custom_version',
  'npm_config_electron_use_remote_checksums',
  'npm_config_electron_custom_dir',
  'npm_config_electron_custom_filename',
  'ELECTRON_MIRROR',
  'ELECTRON_CUSTOM_VERSION',
  'ELECTRON_CUSTOM_DIR',
  'ELECTRON_CUSTOM_FILENAME',
];

/** Copy of `env` without any Electron download override. */
export function stockElectronEnv(env) {
  const clean = { ...env };
  for (const name of Object.keys(clean)) {
    if (ELECTRON_DOWNLOAD_OVERRIDES.includes(name.toLowerCase()) || ELECTRON_DOWNLOAD_OVERRIDES.includes(name)) delete clean[name];
  }
  return clean;
}

/** Pull CFBundleVersion out of an XML Info.plist. */
export function parsePlistBundleVersion(xml) {
  const m = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(xml);
  return m ? m[1].trim() : null;
}

/** Distinct `Electron/<version>` strings embedded in an executable's bytes (the user-agent token). */
export function scanElectronVersions(buf) {
  const found = new Set();
  for (const m of buf.toString('latin1').matchAll(/Electron\/(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/g)) found.add(m[1]);
  return [...found];
}

/**
 * Electron version of an unpacked app. the packager drops Electron's `version` file, so:
 * mac .app -> the framework Info.plist; linux/win dir -> the `Electron/<ver>` token embedded in
 * the app executable (a >20MB root-level file with no extension, or .exe). `version` file wins if present.
 */
export function readPackagedElectronVersion(appPath) {
  const plist = join(appPath, 'Contents/Frameworks/Electron Framework.framework/Resources/Info.plist');
  if (existsSync(plist)) {
    let xml = readFileSync(plist, 'utf8');
    if (!xml.includes('<key>')) xml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', plist], { encoding: 'utf8' });
    return parsePlistBundleVersion(xml);
  }
  const versionFile = join(appPath, 'version');
  if (existsSync(versionFile)) return readFileSync(versionFile, 'utf8').trim();
  if (!existsSync(appPath)) return null;
  const versions = new Set();
  for (const name of readdirSync(appPath)) {
    const file = join(appPath, name);
    if (!/^[^.]+$|\.exe$/i.test(name) || !statSync(file).isFile() || statSync(file).size < 20e6) continue;
    for (const v of scanElectronVersions(readFileSync(file))) versions.add(v);
  }
  return versions.size === 0 ? null : [...versions].sort().join(' ');
}

/** Where a packaged app keeps its resources: mac .app/Contents/Resources, else <unpacked>/resources. */
export function packagedResourcesDir(appPath) {
  const mac = join(appPath, 'Contents/Resources');
  return existsSync(join(appPath, 'Contents')) ? mac : join(appPath, 'resources');
}

/**
 * Throws unless every packaged app carries resources/catalog-trust.json byte-for-byte equal to
 * `trustBytes` (src/main/catalog-trust.production.json). A packaged build ignores any environment
 * override of the catalog trust, so a missing or different file would ship a wrong trust root.
 */
export function assertPackagedCatalogTrust(appPaths, trustBytes) {
  if (appPaths.length === 0) throw new Error('no unpacked app paths given');
  for (const appPath of appPaths) {
    const file = join(packagedResourcesDir(appPath), 'catalog-trust.json');
    if (!existsSync(file)) throw new Error(`${appPath}: ${file} is missing from the packaged app`);
    if (!readFileSync(file).equals(trustBytes)) throw new Error(`${appPath}: catalog-trust.json differs from src/main/catalog-trust.production.json`);
  }
}

/** Throws unless every Linux app carries an executable loadkit-engine; without it the app quietly uses its built-in reader. */
export function assertPackagedEngine(appPaths) {
  for (const appPath of appPaths) {
    if (!/linux.*-unpacked$/.test(basename(appPath))) continue;
    const file = join(packagedResourcesDir(appPath), 'engine', 'loadkit-engine');
    if (!existsSync(file)) throw new Error(`${appPath}: ${file} is missing from the packaged app`);
    if (!(statSync(file).mode & 0o111)) throw new Error(`${appPath}: ${file} is not executable`);
  }
}

/** Throws unless every app path packaged exactly `want`. */
export function assertPackagedElectron(appPaths, want, read = readPackagedElectronVersion) {
  if (!want) throw new Error('package.json has no devDependencies.electron to compare against');
  if (appPaths.length === 0) throw new Error('no unpacked app paths given');
  for (const appPath of appPaths) {
    const got = read(appPath);
    if (got === null) throw new Error(`${appPath}: could not read the packaged Electron version`);
    if (got !== want) throw new Error(`${appPath} packages Electron ${got}, expected ${want} (an Electron download override leaked into the build)`);
  }
}
