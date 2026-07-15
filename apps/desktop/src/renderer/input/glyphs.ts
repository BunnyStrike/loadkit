import type { GlyphFamily } from '@shared/types';

export function glyphFamily(id: string): GlyphFamily {
  const s = id.toLowerCase();
  if (/dualsense|dualshock|playstation|\bps[345]\b/.test(s)) return 'playstation';
  if (/switch|joy-?con|nintendo|pro controller/.test(s)) return 'nintendo';
  if (/steam ?deck/.test(s)) return 'steamdeck';
  if (/xbox|xinput|360/.test(s)) return 'xbox';
  return 'generic';
}

// Face-button labels per family for confirm(0)/back(1)/altAction(2).
export const FACE_LABELS: Record<GlyphFamily, { confirm: string; back: string; altAction: string }> = {
  xbox: { confirm: 'A', back: 'B', altAction: 'X' },
  playstation: { confirm: '✕', back: '◯', altAction: '□' },
  nintendo: { confirm: 'B', back: 'A', altAction: 'Y' },
  steamdeck: { confirm: 'A', back: 'B', altAction: 'X' },
  generic: { confirm: 'A', back: 'B', altAction: 'X' },
};
