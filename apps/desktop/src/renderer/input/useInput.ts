import { useEffect } from 'react';
import { useSetAtom } from 'jotai';
import { GamepadPoller } from './GamepadPoller';
import { InputBridge } from './InputBridge';
import { modalityAtom, sawNonGamepadInputAtom } from './inputMode';
import { navTrace } from './navTrace';
import { rendererTestChannel } from './testChannel';
import { holdForGames } from '@shared/hold-for-games';
import { glyphFamily } from './glyphs';
import type { GlyphFamily, NavIntent } from '@shared/types';

// Two input sources can both fire the SAME physical press: on Linux outside Steam Game Mode,
// Chromium's Gamepad API works fine (GamepadPoller) AND the main-process evdev reader is also
// running (see src/main/gamepad/). Within this window, treat a repeat of the same intent from
// the other source as the same press rather than a second one. Comfortably under GamepadPoller/
// evdev's own 120ms REPEAT_EVERY, so a genuine held-button repeat still comes through.
const DEDUPE_WINDOW_MS = 40;

/** `onTab` receives the bumpers (LB = -1, RB = +1). Optional so harness/test callers that only
 *  care about the mouse/keyboard listeners need not wire it; App.tsx always does. */
export function useInput(
  onGlyphFamily: (f: GlyphFamily) => void,
  onMenu: () => void,
  onTab?: (dir: -1 | 1) => void,
  onSearch?: () => void,
) {
  const setModality = useSetAtom(modalityAtom);
  const setSawNonGamepadInput = useSetAtom(sawNonGamepadInputAtom);
  useEffect(() => {
    const bridge = new InputBridge(window);
    bridge.onMenu(onMenu);
    if (onTab) bridge.onTab(onTab, { base: true });
    if (onSearch) bridge.onSearch(onSearch);
    const poller = new GamepadPoller();
    const lastFired = new Map<NavIntent, number>();
    // A press can outlive this effect while it waits on the game gate below; it must not reach a disposed bridge.
    let disposed = false;
    const testChannel = rendererTestChannel();
    // `path` is where the press came from (`node`: its evdev device node(s), when main sent them). This is
    // the one place that decides whether a press acts or folds into its twin from the other source, so it
    // reports both outcomes for both paths: one physical press is `acted` once. Main reports only what the
    // game gate holds.
    const dispatch = (intent: NavIntent, path: 'chromium' | 'evdev', node?: string) => {
      if (disposed) return;
      const now = performance.now();
      const last = lastFired.get(intent);
      const folded = last !== undefined && now - last < DEDUPE_WINDOW_MS;
      testChannel.emit({ t: 'press', path, intent, fate: folded ? 'folded' : 'acted', ...(node ? { node } : {}) });
      if (folded) return;
      lastFired.set(intent, now);
      setModality('gamepad');
      // Safety net + trail, in that order (see navTrace.ts). When nothing on screen is drawn as
      // selected, a direction press re-enters focus through Norigin's own delegation instead of
      // being aborted by smartNavigate with no origin — the "selector vanished until I hovered
      // something" state reported on a Steam Machine (0.1.19). That press is still forwarded:
      // Norigin's setFocus is async, so the keydown below usually resolves against the recovered
      // key; when it doesn't, the cost is one press that only brought the selector back.
      navTrace.recoverFocusIfLost(intent);
      navTrace.recordIntent(intent);
      bridge.handleIntent(intent);
    };
    // Chromium reports the pad to a visible page even while a game is in front of it (Steam Machine,
    // 2026-10-27), so these presses ask the main process's game gate first, as the evdev ones do there. A
    // failed check lets the press through.
    const gamepadHeld = window.loadkit?.gamepadHeld;
    const fromChromium = (intent: NavIntent) => dispatch(intent, 'chromium');
    const unsub = poller.subscribe(gamepadHeld
      ? holdForGames({ suspended: () => gamepadHeld().catch(() => false) }, fromChromium,
        (intent) => testChannel.emit({ t: 'press', path: 'chromium', intent, fate: 'held' }))
      : fromChromium);
    // Main-process evdev reader (Linux only; no-ops elsewhere — see src/main/gamepad/reader.ts).
    // window.loadkit is undefined in some test/harness contexts, matching the `!window.loadkit`
    // guard used elsewhere in this app (e.g. screens/Detail.tsx).
    const unsubEvdev = window.loadkit?.onGamepadIntent?.((intent, node) => dispatch(intent, 'evdev', node));
    const onConnect = (e: GamepadEvent) => onGlyphFamily(glyphFamily(e.gamepad.id));
    let lastPointer: { x: number; y: number } | null = null;
    const onMouse = () => {
      bridge.cancelPending();
      setModality('mouse');
      setSawNonGamepadInput(true);
    };
    const onMove = (e: MouseEvent) => {
      // Layout/scroll can generate a move at the parked cursor's coordinates.
      if (lastPointer?.x === e.clientX && lastPointer.y === e.clientY) return;
      lastPointer = { x: e.clientX, y: e.clientY };
      onMouse();
    };
    // InputBridge drives Norigin by dispatching SYNTHETIC keydown events (isTrusted === false).
    // Real hardware key presses have isTrusted === true. Without this guard, every gamepad nav
    // would immediately flip modality back to 'keyboard', breaking glyphs/mode resolution — and
    // would falsely mark a gamepad-only session as having seen non-gamepad input.
    // `[` and `]` are the keyboard's L1/R1: same path, so a screen that owns the bumpers owns these.
    const onBracket = (e: KeyboardEvent) => {
      if (!e.isTrusted || e.ctrlKey || e.metaKey || e.altKey || (e.key !== '[' && e.key !== ']')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      // Same overlay test InputBridge uses: a dialog or menu owns the keyboard, so the page behind must not change.
      if (document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]')) return;
      bridge.handleIntent(e.key === ']' ? 'tabNext' : 'tabPrev');
    };
    const onKey = (e: KeyboardEvent) => { if (!e.isTrusted) return; onBracket(e); bridge.cancelPending(); setModality('keyboard'); setSawNonGamepadInput(true); };
    window.addEventListener('gamepadconnected', onConnect);
    window.addEventListener('mousemove', onMove, { passive: true, capture: true });
    window.addEventListener('mousedown', onMouse, { passive: true, capture: true });
    window.addEventListener('wheel', onMouse, { passive: true, capture: true });
    window.addEventListener('keydown', onKey, true);
    poller.start();
    return () => {
      disposed = true;
      unsub(); unsubEvdev?.(); poller.stop(); bridge.dispose();
      window.removeEventListener('gamepadconnected', onConnect);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mousedown', onMouse, true);
      window.removeEventListener('wheel', onMouse, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onGlyphFamily, onMenu, onTab, onSearch, setModality, setSawNonGamepadInput]);
}
