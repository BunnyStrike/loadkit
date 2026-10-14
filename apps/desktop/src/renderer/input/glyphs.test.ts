import { describe, it, expect } from 'vitest';
import { glyphFamily, FACE_LABELS } from './glyphs';

describe('glyphFamily', () => {
  it('detects PlayStation', () => { expect(glyphFamily('DualSense Wireless Controller')).toBe('playstation'); });
  it('detects Nintendo', () => { expect(glyphFamily('Pro Controller (Switch)')).toBe('nintendo'); });
  it('detects Steam Deck', () => { expect(glyphFamily('Steam Deck Controller')).toBe('steamdeck'); });
  it('defaults to xbox for xinput-style ids', () => { expect(glyphFamily('Xbox 360 Controller')).toBe('xbox'); });
  it('falls back to generic', () => { expect(glyphFamily('Unknown HID')).toBe('generic'); });
});

describe('FACE_LABELS', () => {
  it('labels the north face button, bumpers and start per family', () => {
    expect(FACE_LABELS.xbox).toMatchObject({ north: 'Y', bumperL: 'LB', bumperR: 'RB', start: '☰' });
    expect(FACE_LABELS.playstation).toMatchObject({ north: '△', bumperL: 'L1', bumperR: 'R1' });
    expect(FACE_LABELS.nintendo).toMatchObject({ north: 'X', bumperL: 'L', bumperR: 'R', start: '+' });
  });
});
