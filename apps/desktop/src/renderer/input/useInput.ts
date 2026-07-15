import { useEffect } from 'react';
import { useSetAtom } from 'jotai';
import { GamepadPoller } from './GamepadPoller';
import { InputBridge } from './InputBridge';
import { modalityAtom } from './inputMode';
import { glyphFamily } from './glyphs';
import type { GlyphFamily, NavIntent } from '@shared/types';

export function useInput(onGlyphFamily: (f: GlyphFamily) => void, onMenu: () => void) {
  const setModality = useSetAtom(modalityAtom);
  useEffect(() => {
    const bridge = new InputBridge(window);
    bridge.onMenu(onMenu);
    const poller = new GamepadPoller();
    const unsub = poller.subscribe((intent: NavIntent) => {
      setModality('gamepad');
      bridge.handleIntent(intent);
    });
    const onConnect = (e: GamepadEvent) => onGlyphFamily(glyphFamily(e.gamepad.id));
    const onMouse = () => setModality('mouse');
    // InputBridge drives Norigin by dispatching SYNTHETIC keydown events (isTrusted === false).
    // Real hardware key presses have isTrusted === true. Without this guard, every gamepad nav
    // would immediately flip modality back to 'keyboard', breaking glyphs/mode resolution.
    const onKey = (e: KeyboardEvent) => { if (!e.isTrusted) return; setModality('keyboard'); };
    window.addEventListener('gamepadconnected', onConnect);
    window.addEventListener('mousemove', onMouse, { passive: true });
    window.addEventListener('keydown', onKey);
    poller.start();
    return () => {
      unsub(); poller.stop();
      window.removeEventListener('gamepadconnected', onConnect);
      window.removeEventListener('mousemove', onMouse);
      window.removeEventListener('keydown', onKey);
    };
  }, [onGlyphFamily, onMenu, setModality]);
}
