import { describe, it, expect } from 'vitest';
import { glyphFamily } from './glyphs';

describe('glyphFamily', () => {
  it('detects PlayStation', () => { expect(glyphFamily('DualSense Wireless Controller')).toBe('playstation'); });
  it('detects Nintendo', () => { expect(glyphFamily('Pro Controller (Switch)')).toBe('nintendo'); });
  it('detects Steam Deck', () => { expect(glyphFamily('Steam Deck Controller')).toBe('steamdeck'); });
  it('defaults to xbox for xinput-style ids', () => { expect(glyphFamily('Xbox 360 Controller')).toBe('xbox'); });
  it('falls back to generic', () => { expect(glyphFamily('Unknown HID')).toBe('generic'); });
});
