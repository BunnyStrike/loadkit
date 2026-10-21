import { describe, it, expect } from 'vitest';
import type { AppInfo, PlatformInfo } from '@shared/types';
import { deviceSentences, layoutReason } from './deviceSentences';

const plat = (over: Partial<PlatformInfo> = {}): PlatformInfo => ({
  os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
  deviceClass: 'generic-linux', screen: { width: 1920, height: 1080 }, ...over,
});
const app = (over: Partial<AppInfo> = {}): AppInfo => ({
  version: '0.1.54', updateStatus: { kind: 'idle' }, lastCheck: { state: 'ok' }, ...over,
});
const texts = (p: PlatformInfo, modality: 'mouse' | 'gamepad' = 'mouse', a: AppInfo = app()) =>
  deviceSentences(p, { modality, mode: 'desktop', app: a }).map((s) => s.text);

describe('deviceSentences', () => {
  it('names a Steam Machine and Game Mode', () => {
    const t = texts(plat({ deviceClass: 'steam-machine', isGameMode: true }));
    expect(t.join('\n')).toContain('Steam Machine');
    expect(t).toContain('In Game Mode');
  });
  it('names a Steam Deck OLED', () => {
    expect(texts(plat({ deviceClass: 'steamdeck-oled', isSteamDeck: true })).join('\n')).toContain('Steam Deck OLED');
  });
  it('uses Mac wording on macOS', () => {
    const t = texts(plat({ os: 'macos', nodePlatform: 'darwin', deviceClass: 'generic-desktop' })).join('\n');
    expect(t).toContain('Mac');
  });
  it('reports a working controller', () => {
    expect(texts(plat(), 'gamepad')).toContain('Controller working');
  });
  it('says what is being used otherwise', () => {
    expect(texts(plat(), 'mouse').join('\n')).toMatch(/mouse and keyboard/i);
  });
  it('reports a ready update as a warning', () => {
    const s = deviceSentences(plat(), { modality: 'mouse', mode: 'desktop', app: app({ updateStatus: { kind: 'ready', version: '0.1.55' } }) });
    const u = s.find((x) => x.text.includes('0.1.55'))!;
    expect(u.tone).toBe('warn');
  });
  it('never outputs true or false', () => {
    for (const dc of ['steamdeck-lcd', 'steamdeck-oled', 'steam-machine', 'bazzite-desktop', 'generic-linux', 'generic-desktop'] as const) {
      for (const g of [true, false]) {
        const t = texts(plat({ deviceClass: dc, isGameMode: g, isSteamDeck: dc.startsWith('steamdeck') }), g ? 'gamepad' : 'mouse').join('\n');
        expect(t).not.toMatch(/\b(true|false)\b/i);
      }
    }
  });
});

describe('layoutReason', () => {
  it('Game Mode picks TV', () => {
    expect(layoutReason(plat({ isGameMode: true, screen: { width: 3840, height: 2160 } }), { width: 3840 }))
      .toBe('Auto picked TV because Loadkit is running in Game Mode on a 4K screen.');
  });
  it('a narrow screen picks Handheld', () => {
    expect(layoutReason(plat({ screen: { width: 800, height: 600 } }), { width: 800 })).toMatch(/^Auto picked Handheld/);
  });
  it('defaults to Desktop', () => {
    expect(layoutReason(plat({ os: 'macos', deviceClass: 'generic-desktop' }), { width: 1440 })).toMatch(/^Auto picked Desktop/);
  });
});
