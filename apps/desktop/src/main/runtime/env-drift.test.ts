// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CREDENTIAL_PATTERN } from '../../shared/launch-profile';
import { credentialVariable } from './environment';
import { managedUmuEnvironment, REQUIRED_UMU_ENV } from './umu';

describe('copies that must not drift', () => {
  it('the shared credential pattern is the one main uses', () => {
    const source = readFileSync(path.join(__dirname, 'environment.ts'), 'utf8');
    expect(source).toContain(`/${CREDENTIAL_PATTERN.source}/${CREDENTIAL_PATTERN.flags}`);
    // Behaviourally too (XAUTHORITY is the one name main exempts; the shared copy is stricter and refuses it).
    for (const name of ['GOG_TOKEN', 'MY_SECRET', 'PASSWORD', 'AWS_CREDENTIAL', 'API_KEY', 'APIKEY', 'PRIVATE_KEY', 'ACCESS_KEY', 'AUTH_HEADER', 'COOKIE_JAR',
      'DXVK_HUD', 'PROTON_ENABLE_HDR', 'WINEDLLOVERRIDES', 'MANGOHUD', 'HOME', 'PATH', 'SDL_VIDEODRIVER'])
      expect(CREDENTIAL_PATTERN.test(name), name).toBe(credentialVariable(name));
  });

  it('REQUIRED_UMU_ENV lists exactly what managedUmuEnvironment sets, for both stores', () => {
    const input = { dataRoot: '/d', cacheRoot: '/c', protonPath: '/p', prefixPath: '/w', storageRoot: '/s', gameId: '1' };
    const keys = new Set([...Object.keys(managedUmuEnvironment({}, input)), ...Object.keys(managedUmuEnvironment({}, { ...input, store: 'epic' }))]);
    expect([...keys].sort()).toEqual([...REQUIRED_UMU_ENV].sort());
  });
});
