// @vitest-environment node
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUNDLED_TRUST_FILE } from '../src/main/catalog-config';

const appDir = new URL('../', import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, appDir), 'utf8');
const uncommented = (s: string) => s.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');

describe('packaged builds ship the production catalog trust', () => {
  const config = uncommented(read('electron-builder.yml'));

  it('electron-builder.yml copies the derived trust file into resources/ under the name the app resolves', () => {
    const entry = /^\s*-\s*\{\s*from:\s*"([^"]+)",\s*to:\s*"([^"]+)"\s*\}/gm;
    const resources = [...config.matchAll(entry)].map(m => ({ from: m[1], to: m[2] }));
    expect(resources).toContainEqual({ from: 'src/main/catalog-trust.production.json', to: BUNDLED_TRUST_FILE });
    for (const { from } of resources) expect(existsSync(new URL(from, appDir)), from).toBe(true);
  });

  it('the extraResources block is shared by every target (no per-platform override drops it)', () => {
    // extraResources must be top-level; mac/win/linux sections must not redefine it.
    expect(config.match(/extraResources:/g)).toHaveLength(1);
    expect(config.match(/^extraResources:/m)).not.toBeNull();
  });

  it('every pack path uses that one electron-builder.yml (no alternate --config), including the Docker AppImage build', () => {
    const pkg = JSON.parse(read('package.json')).scripts as Record<string, string>;
    for (const [name, cmd] of Object.entries(pkg)) expect(cmd, `package.json script "${name}"`).not.toMatch(/--config|\s-c\s/);
    const files = [...readdirSync(new URL('scripts/', appDir)).filter(f => /\.(sh|mjs)$/.test(f)).map(f => `scripts/${f}`), 'Dockerfile.appimage'];
    for (const f of files) expect(uncommented(read(f)), f).not.toMatch(/--config|\s-c\s+\S+\.ya?ml/);
    // The Docker build copies the whole monorepo, so the committed trust file is inside the image.
    expect(read('Dockerfile.appimage')).toMatch(/^COPY \. \.$/m);
    for (const entry of ['pack', 'pack:win']) expect(pkg[entry], entry).toContain('electron-builder-stock.mjs');
    expect(read('scripts/pack-mac.sh')).toContain('electron-builder');
  });
});
