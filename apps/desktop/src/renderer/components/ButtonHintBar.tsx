import { useAtomValue } from 'jotai';
import type { GlyphFamily } from '@shared/types';
import { modalityAtom } from '../input/inputMode';
import { FACE_LABELS } from '../input/glyphs';
import { heroActionFocusAtom } from '../lib/heroFocus';

// Labels the hero's own quick actions use — kept alongside heroActionFocusAtom's 'play'/'details'
// values rather than in FeaturedHero, since this is the one place that turns that state into a
// user-visible string.
const HERO_ACTION_LABEL: Record<'play' | 'details', string> = { play: 'Play', details: 'Details' };

function Hint({ glyph, label }: { glyph: string; label: string }) {
  return (
    <span className="flex items-center gap-2 text-muted">
      <span className="grid h-6 min-w-6 place-items-center rounded-md border border-line-strong bg-surface px-1.5
        font-display text-[0.85em] font-bold text-fg">
        {glyph}
      </span>
      <span className="text-[0.8em]">{label}</span>
    </span>
  );
}

export function ButtonHintBar({ family, hints }: {
  family: GlyphFamily;
  hints: { confirm: string; back: string; altAction?: string };
}) {
  const modality = useAtomValue(modalityAtom);
  // Reads its own extra bit of state (which hero quick action, if any, currently has focus)
  // rather than App.tsx computing and passing it down — the caller's `hints` prop stays the
  // plain per-screen default, and this is the one place that turns focus state into a label,
  // matching how it already owns turning `family` into glyphs.
  const heroAction = useAtomValue(heroActionFocusAtom);
  if (modality === 'mouse' || modality === 'touch') return null;
  const labels = FACE_LABELS[family];
  // Only the confirm hint changes when a hero action is focused (e.g. "A = Play" / "A =
  // Details") — altAction stays whatever the caller passed (today: "Menu", a global action
  // unrelated to which hero button has focus). A second hint offering to trigger the OTHER
  // hero action via altAction was deliberately left out: nothing currently wires that key press
  // to fire it, and a hint for a keypress that does nothing would be worse than no hint.
  const confirmLabel = heroAction ? HERO_ACTION_LABEL[heroAction] : hints.confirm;
  return (
    <footer className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-5 border-t border-line
      bg-[rgba(9,11,15,0.82)] py-2.5 backdrop-blur-xl"
      style={{ paddingLeft: 'max(var(--overscan), var(--pad-shell))', paddingRight: 'max(var(--overscan), var(--pad-shell))' }}>
      <Hint glyph={labels.confirm} label={confirmLabel} />
      <Hint glyph={labels.back} label={hints.back} />
      {hints.altAction && <Hint glyph={labels.altAction} label={hints.altAction} />}
      <span className="ml-auto font-display text-[0.72em] font-medium tracking-[0.22em] text-muted-2">LOADKIT</span>
    </footer>
  );
}
