import type { NavIntent } from '@shared/types';

const KEY_FOR: Partial<Record<NavIntent, string>> = {
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  confirm: 'Enter', back: 'Escape', altAction: 'x',
};

export class InputBridge {
  private target: EventTarget;
  private menuCb?: () => void;
  private tabCb?: (dir: -1 | 1) => void;
  constructor(target: EventTarget = window) { this.target = target; }

  onMenu(cb: () => void) { this.menuCb = cb; }
  onTab(cb: (dir: -1 | 1) => void) { this.tabCb = cb; }

  handleIntent(intent: NavIntent): void {
    if (intent === 'menu') return void this.menuCb?.();
    if (intent === 'tabNext') return void this.tabCb?.(1);
    if (intent === 'tabPrev') return void this.tabCb?.(-1);
    const key = KEY_FOR[intent];
    if (key) this.target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  }
}
