import { describe, it, expect } from 'vitest';
import { hiddenStart, resolveWindowMode } from './window';
const P = (o: Partial<import('../shared/types').PlatformInfo> = {}) => ({ os:'linux', nodePlatform:'linux', isSteamDeck:false, isGameMode:false, deviceClass:'generic-desktop', screen:{width:1920,height:1080}, ...o }) as any;
describe('resolveWindowMode', () => {
  it('LOADKIT_WINDOWED env forces windowed', () => {
    expect(resolveWindowMode({ env:{ LOADKIT_WINDOWED:'1' }, platform:P({ isGameMode:true }), override:'big-picture' }).fullscreen).toBe(false);
  });
  it('override big-picture → fullscreen', () => {
    expect(resolveWindowMode({ env:{}, platform:P(), override:'big-picture' }).fullscreen).toBe(true);
  });
  it('override desktop → windowed (with size + min size)', () => {
    const m = resolveWindowMode({ env:{}, platform:P({ isGameMode:true }), override:'desktop' });
    expect(m.fullscreen).toBe(false);
    if (!m.fullscreen) { expect(m.width).toBeGreaterThan(0); expect(m.minWidth).toBeGreaterThan(0); }
  });
  it('auto + Game Mode → fullscreen', () => {
    expect(resolveWindowMode({ env:{}, platform:P({ isGameMode:true }), override:'auto' }).fullscreen).toBe(true);
  });
  it('auto + Steam Deck device → fullscreen', () => {
    expect(resolveWindowMode({ env:{}, platform:P({ deviceClass:'steamdeck-oled' }), override:'auto' }).fullscreen).toBe(true);
  });
  it('auto + generic desktop → windowed', () => {
    expect(resolveWindowMode({ env:{}, platform:P({ deviceClass:'generic-desktop' }), override:'auto' }).fullscreen).toBe(false);
  });

  // The remembered size only ever applies to a WINDOWED result. A fullscreen one has no
  // width/height to carry, and a couch device must not be handed a desktop's leftover size.
  it('uses a remembered size when windowed', () => {
    const m = resolveWindowMode({ env:{}, platform:P(), override:'auto', savedSize:{ width:1600, height:1000 } });
    expect(m.fullscreen).toBe(false);
    if (!m.fullscreen) { expect(m.width).toBe(1600); expect(m.height).toBe(1000); }
  });

  it('falls back to the default size when nothing is remembered', () => {
    const m = resolveWindowMode({ env:{}, platform:P(), override:'auto' });
    expect(m.fullscreen).toBe(false);
    if (!m.fullscreen) { expect(m.width).toBe(1280); expect(m.height).toBe(800); }
  });

  it('keeps the minimums even with a remembered size', () => {
    const m = resolveWindowMode({ env:{}, platform:P(), override:'auto', savedSize:{ width:1600, height:1000 } });
    if (!m.fullscreen) { expect(m.minWidth).toBe(960); expect(m.minHeight).toBe(640); }
  });

  it('a remembered size never turns a fullscreen decision into a window', () => {
    const m = resolveWindowMode({ env:{}, platform:P({ isGameMode:true }), override:'auto', savedSize:{ width:1600, height:1000 } });
    expect(m.fullscreen).toBe(true);
  });

  it('the dev windowed escape hatch still honours a remembered size', () => {
    const m = resolveWindowMode({ env:{ LOADKIT_WINDOWED:'1' }, platform:P({ isGameMode:true }), override:'big-picture', savedSize:{ width:1440, height:900 } });
    expect(m.fullscreen).toBe(false);
    if (!m.fullscreen) { expect(m.width).toBe(1440); }
  });
});

describe('hiddenStart', () => {
  const display = { width: 3840, height: 2160 }, desktop = { fullscreen: false as const, width: 1280, height: 800, minWidth: 960, minHeight: 640 };
  it('starts a full screen window at display size on X11, where full screen would put it on screen at once', () => {
    expect(hiddenStart({ fullscreen: true }, 'x11', display)).toEqual({ options: { show: false, fullscreen: false, ...display }, fullscreenOnShow: true });
    expect(hiddenStart({ fullscreen: true }, 'other', display)).toEqual({ options: { show: false, fullscreen: true }, fullscreenOnShow: false });
    expect(hiddenStart(desktop, 'x11', display)).toEqual({ options: { show: false, ...desktop }, fullscreenOnShow: false });
  });
  it('never hides the window on Wayland, where a hidden one can stay frozen', () => {
    for (const mode of [{ fullscreen: true as const }, desktop]) {
      expect(hiddenStart(mode, 'wayland', display)).toEqual({ options: { show: true, ...mode }, fullscreenOnShow: false });
    }
  });
});
