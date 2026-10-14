import { useAtomValue } from 'jotai';
import { useEffect, useState } from 'react';
import type { GlyphFamily } from '@shared/types';
import { modalityAtom } from '../input/inputMode';
import { FACE_LABELS } from '../input/glyphs';
import { viewportOverflows } from '../input/controllerScroll';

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
  hints: { confirm: string; back: string; altAction?: string; north?: string; start?: string };
}) {
  const modality = useAtomValue(modalityAtom);
  const [canScroll, setCanScroll] = useState(false);
  useEffect(() => {
    const update = () => setCanScroll(viewportOverflows());
    update();
    const observer = new MutationObserver(update);
    const viewport = document.querySelector('[data-scroll-viewport]');
    if (viewport) observer.observe(viewport, { childList: true, subtree: true });
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (viewport) resizeObserver?.observe(viewport);
    window.addEventListener('resize', update);
    return () => { observer.disconnect(); resizeObserver?.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  if (modality !== 'gamepad') return null;
  const labels = FACE_LABELS[family];
  return (
    <footer className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-5 border-t border-line
      bg-[rgba(9,11,15,0.82)] py-2.5 backdrop-blur-xl"
      style={{ paddingLeft: 'max(var(--overscan), var(--pad-shell))', paddingRight: 'max(var(--overscan), var(--pad-shell))' }}>
      <Hint glyph={labels.confirm} label={hints.confirm} />
      <Hint glyph={labels.back} label={hints.back} />
      {hints.altAction && <Hint glyph={labels.altAction} label={hints.altAction} />}
      {hints.north && <Hint glyph={labels.north} label={hints.north} />}
      {hints.start && <Hint glyph={labels.start} label={hints.start} />}
      {canScroll && <Hint glyph="RS" label="Scroll" />}
      <span className="ml-auto font-display text-[0.72em] font-medium tracking-[0.22em] text-muted-2">LOADKIT</span>
    </footer>
  );
}
