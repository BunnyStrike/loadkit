import { useAtomValue } from 'jotai';
import type { GlyphFamily } from '@shared/types';
import { modalityAtom } from '../input/inputMode';
import { FACE_LABELS } from '../input/glyphs';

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
  if (modality === 'mouse' || modality === 'touch') return null;
  const labels = FACE_LABELS[family];
  return (
    <footer className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-5 border-t border-line
      bg-[rgba(9,11,15,0.82)] py-2.5 backdrop-blur-xl"
      style={{ paddingLeft: 'max(var(--overscan), var(--pad-shell))', paddingRight: 'max(var(--overscan), var(--pad-shell))' }}>
      <Hint glyph={labels.confirm} label={hints.confirm} />
      <Hint glyph={labels.back} label={hints.back} />
      {hints.altAction && <Hint glyph={labels.altAction} label={hints.altAction} />}
      <span className="ml-auto font-display text-[0.72em] font-medium tracking-[0.22em] text-muted-2">LOADKIT</span>
    </footer>
  );
}
