import type { GlyphFamily } from '@shared/types';

export function glyphFamily(id: string): GlyphFamily {
  const s = id.toLowerCase();
  if (/dualsense|dualshock|playstation|\bps[345]\b/.test(s)) return 'playstation';
  if (/switch|joy-?con|nintendo|pro controller/.test(s)) return 'nintendo';
  if (/steam ?deck/.test(s)) return 'steamdeck';
  if (/xbox|xinput|360/.test(s)) return 'xbox';
  return 'generic';
}

// Face-button labels per family for confirm(0)/back(1)/altAction(2)/north(3), plus bumpers and Start.
export const FACE_LABELS: Record<GlyphFamily, {
  confirm: string; back: string; altAction: string; north: string; bumperL: string; bumperR: string; start: string;
}> = {
  xbox: { confirm: 'A', back: 'B', altAction: 'X', north: 'Y', bumperL: 'LB', bumperR: 'RB', start: '☰' },
  playstation: { confirm: '✕', back: '◯', altAction: '□', north: '△', bumperL: 'L1', bumperR: 'R1', start: '☰' },
  nintendo: { confirm: 'B', back: 'A', altAction: 'Y', north: 'X', bumperL: 'L', bumperR: 'R', start: '+' },
  steamdeck: { confirm: 'A', back: 'B', altAction: 'X', north: 'Y', bumperL: 'LB', bumperR: 'RB', start: '☰' },
  generic: { confirm: 'A', back: 'B', altAction: 'X', north: 'Y', bumperL: 'LB', bumperR: 'RB', start: '☰' },
};
