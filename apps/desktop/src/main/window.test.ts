import { describe, it, expect } from 'vitest';
import { resolveWindowMode } from './window';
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
});
