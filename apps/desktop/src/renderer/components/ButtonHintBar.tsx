import { useAtomValue } from 'jotai';
import type { GlyphFamily } from '@shared/types';
import { modalityAtom } from '../input/inputMode';
import { FACE_LABELS } from '../input/glyphs';

export function ButtonHintBar({ family, hints }: {
  family: GlyphFamily;
  hints: { confirm: string; back: string; altAction?: string };
}) {
  const modality = useAtomValue(modalityAtom);
  if (modality === 'mouse' || modality === 'touch') return null;
  const labels = FACE_LABELS[family];
  return (
    <footer className="fixed inset-x-0 bottom-0 flex gap-6 bg-surface/90 px-[var(--overscan)] py-2 text-sm"
      style={{ paddingLeft: 'max(var(--overscan), 16px)' }}>
      <span><b>{labels.confirm}</b> {hints.confirm}</span>
      <span><b>{labels.back}</b> {hints.back}</span>
      {hints.altAction && <span><b>{labels.altAction}</b> {hints.altAction}</span>}
    </footer>
  );
}
