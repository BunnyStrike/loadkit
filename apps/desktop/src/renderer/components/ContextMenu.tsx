import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pause, resume } from '@noriginmedia/norigin-spatial-navigation';

export type ContextMenuItem = { label: string; onSelect: () => void; danger?: boolean };

// Same "no themed token for this" idiom RecipeView.tsx/Login.tsx/NoControllerHint.tsx use for
// warning/destructive text (`var(--danger, #ff5f6d)`) — reused here for the Remove item.
const DANGER = 'text-[color:var(--danger,#ff5f6d)]';

/**
 * A right-click context menu, positioned at a viewport point (`x`/`y` — pass `e.clientX/clientY`
 * directly, since this renders `position: fixed`). The game tile also opens it through the
 * controller's Menu secondary action. Deliberately NOT a Norigin `useFocusable`: Arrow/Enter/
 * Escape handling is self-contained and pauses background spatial navigation. A window capture
 * listener handles both physical keys and InputBridge's window-dispatched controller keys, so it
 * works the same whether or not focus actually lands inside the menu (jsdom focus() is flaky in
 * tests, and a floating menu isn't otherwise part of the app's tab order).
 */
export function ContextMenu({ x, y, items, onClose }: {
  x: number; y: number; items: ContextMenuItem[]; onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x, y });
  const [highlighted, setHighlighted] = useState(0);

  // Keep latest items/onClose/highlighted reachable from the mount-once listener below without
  // re-registering document listeners on every keystroke or every parent re-render.
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);
  const highlightedRef = useRef(highlighted);
  useEffect(() => { highlightedRef.current = highlighted; }, [highlighted]);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  // Clamp to the viewport once the menu's real size is known — its size depends on its own
  // content (item count/label length), so a pre-render guess isn't reliable. Runs before paint
  // (useLayoutEffect, not useEffect) so there's no visible reposition flash off-screen.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const clampedX = Math.max(0, Math.min(x, window.innerWidth - rect.width));
    const clampedY = Math.max(0, Math.min(y, window.innerHeight - rect.height));
    setPos({ x: clampedX, y: clampedY });
  }, [x, y]);

  const selectIndex = (i: number) => {
    const item = itemsRef.current[i];
    if (!item) return;
    item.onSelect();
    onCloseRef.current();
  };

  // Belt-and-suspenders against the SAME keystroke also reaching the background game grid, across
  // both the mechanisms that could otherwise deliver it there:
  //
  // 1. Norigin's own engine listens at the window level for Arrow/Enter regardless of DOM event
  //    propagation (it's not a React/DOM listener the menu's stopPropagation below can intercept)
  //    — and `useHoverFocus` already synced Norigin's *current* focus onto the tile that was
  //    right-clicked, so without this, ArrowDown+Enter here would ALSO move/launch that tile.
  //    `pause()`/`resume()` (both real exports of `@noriginmedia/norigin-spatial-navigation`,
  //    re-exported from -core) definitively stop Norigin from reacting while the menu is open,
  //    regardless of event phase.
  // 2. App.tsx's global Escape handler IS a window-level DOM `keydown` listener, so `stopPropagation`
  //    on the keys this menu consumes (below) stops Escape here from also popping the route.
  useEffect(() => {
    pause();
    return () => resume();
  }, []);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onCloseRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onCloseRef.current(); return; }
      const n = itemsRef.current.length;
      if (n === 0) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopImmediatePropagation(); setHighlighted((h) => (h + 1) % n); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); setHighlighted((h) => (h - 1 + n) % n); return; }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopImmediatePropagation();
        selectIndex(highlightedRef.current);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
    // Mount-once: refs above keep this in sync with the latest items/onClose/highlighted without
    // tearing down and re-adding the document listeners on every render. (Reading only refs is
    // also why exhaustive-deps has nothing to say here — it was carrying a disable directive for
    // a warning it never emits, removed 2026-09-09 when this app was first linted.)
  }, []);

  return (
    <div ref={menuRef} role="menu" style={{ position: 'fixed', left: pos.x, top: pos.y, zIndex: 50 }}
      className="min-w-[9rem] overflow-hidden rounded-sm2 border border-line-strong bg-surface py-1
        shadow-[0_14px_34px_-18px_rgba(0,0,0,0.85)]">
      {items.map((item, i) => (
        <button key={item.label} type="button" role="menuitem" onClick={() => selectIndex(i)}
          onMouseEnter={() => setHighlighted(i)}
          className={`block w-full truncate px-3 py-1.5 text-left text-[0.8em] font-medium transition-colors
            ${i === highlighted ? 'bg-surface-2' : ''}
            ${item.danger ? DANGER : i === highlighted ? 'text-fg' : 'text-muted'}`}>
          {item.label}
        </button>
      ))}
    </div>
  );
}
