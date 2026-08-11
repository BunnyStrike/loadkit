import { useAtomValue } from 'jotai';
import type { AppEntry } from '@shared/types';
import { MotionArt } from './MotionArt';
import { focusedEntryAtom } from '../lib/focusedEntry';

export function FeaturedHero({ onOpen, favoriteIds }: { onOpen: (e: AppEntry) => void; favoriteIds: string[] }) {
  const entry = useAtomValue(focusedEntryAtom);
  return (
    <div data-hero className="sticky top-0 z-10 h-[38vh] overflow-hidden">
      {entry && (
        // key={entry.id} remounts this whole layer on every focus change, which is what drives
        // the crossfade below: `.hero-fade` (a ~250ms opacity keyframe, see globals.css) plays on
        // the fresh instance while the previous one is simply gone (no exit animation) — a plain
        // fade-in of the incoming art rather than the old `tile-in` entrance (translateY + scale),
        // which was built for tiles appearing, not for one hero cross-dissolving into the next.
        <div key={entry.id} className="absolute inset-0 hero-fade">
          <div className="absolute inset-0">
            <MotionArt name={entry.name} art={entry.art} kind="cover-2:3" active className="h-full w-full scale-110 blur-[2px]" />
          </div>
          <div className="absolute inset-0 bg-gradient-to-t from-[rgba(8,9,12,0.96)] via-[rgba(8,9,12,0.55)] to-[rgba(8,9,12,0.25)]" />
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-6 px-shell pb-6">
            <div className="min-w-0">
              <div className="font-display text-[2.4em] font-bold leading-none tracking-tight text-fg">{entry.name}</div>
              <div className="mt-2 text-[0.9em] uppercase tracking-wider text-muted">
                {entry.category}{entry.subCategory ? ` · ${entry.subCategory}` : ''}
                {favoriteIds.includes(entry.id) ? ' · ★' : ''}
              </div>
            </div>
            <button onClick={() => onOpen(entry)}
              className="rounded-sm2 border border-accent bg-accent px-6 py-2.5 font-display text-[0.9em] font-semibold uppercase tracking-wider text-accent-ink">
              Open
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
