import { describe, expect, it } from 'vitest';
import { addPin, loadPins, pinsPath, removePin, savePins, tileKey } from './pins';

const t = (instanceId: string, world?: string) => ({
  instanceId, name: instanceId,
  target: world ? { kind: 'world' as const, world } : { kind: 'instance' as const },
});

describe('pins', () => {
  it('stores under Loadkit userData, never inside Prism', () => {
    expect(pinsPath('/u')).toBe('/u/loadkit/minecraft/pins.json');
  });

  it('round-trips', () => {
    let written = '';
    savePins((_p, s) => { written = s; }, '/u/p.json', [t('vanilla', 'MyBase')]);
    expect(loadPins(() => written, '/u/p.json')).toEqual([t('vanilla', 'MyBase')]);
  });

  it('returns no pins rather than throwing when the file is absent', () => {
    expect(loadPins(() => null, '/u/p.json')).toEqual([]);
  });

  // A corrupt pins file must not brick the hub — the player would have no way to recover.
  it('returns no pins rather than throwing on malformed JSON', () => {
    expect(loadPins(() => '{not json', '/u/p.json')).toEqual([]);
  });

  it('pinning the same tile twice is a no-op', () => {
    const once = addPin([], t('vanilla', 'MyBase'));
    expect(addPin(once, t('vanilla', 'MyBase'))).toHaveLength(1);
  });

  it('distinguishes two worlds in the same instance', () => {
    expect(tileKey(t('vanilla', 'A'))).not.toBe(tileKey(t('vanilla', 'B')));
  });

  it('removes by key', () => {
    const tiles = addPin(addPin([], t('a')), t('b'));
    expect(removePin(tiles, tileKey(t('a')))).toEqual([t('b')]);
  });
});
