import { controllerCode } from './navigation';
import type { NavIntent } from '@shared/types';
import { getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { fallbackScroll, scrollForIntent, type ScrollIntent } from './controllerScroll';
import { FOCUS_SETTLE_MS } from './navTrace';
import { dispatchTab, pushTabHandler, type TabHandler } from './tabHandlers';

const KEY_FOR: Partial<Record<NavIntent, string>> = {
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  confirm: 'Enter', back: 'Escape', altAction: 'x',
};

export class InputBridge {
  private target: EventTarget;
  private menuCb?: () => void;
  private searchCb?: () => void;
  private tabOffs: (() => void)[] = [];
  private pending: {
    intent: 'up' | 'down' | 'left' | 'right';
    focusKey: string;
    focusElement: Element;
    timer: unknown;
  } | null = null;
  constructor(target: EventTarget = window, private deps: {
    getFocus(): string | null | undefined;
    setTimeout(cb: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
    focusedElement(): Element | null;
    modalOpen(): boolean;
  } = {
    getFocus: getCurrentFocusKey,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis) as (handle: unknown) => void,
    focusedElement: () => document.querySelector('.is-focused'),
    modalOpen: () => document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]') !== null,
  }) { this.target = target; }

  onMenu(cb: () => void) { this.menuCb = cb; }
  onSearch(cb: () => void) { this.searchCb = cb; }
  /** Joins the shared bumper handler stack (see tabHandlers.ts); undone by `dispose`. */
  onTab(cb: TabHandler, opts: { base?: boolean } = {}) { this.tabOffs.push(pushTabHandler(cb, opts)); }

  cancelPending(): void {
    if (!this.pending) return;
    this.deps.clearTimeout(this.pending.timer);
    this.pending = null;
  }

  private settlePending(): void {
    const pending = this.pending;
    if (!pending) return;
    this.cancelPending();
    if (this.deps.modalOpen()) return;
    const currentElement = this.deps.focusedElement();
    if (!currentElement || currentElement !== pending.focusElement || !currentElement.isConnected) return;
    if (this.deps.getFocus() === pending.focusKey) fallbackScroll(pending.intent);
  }

  dispose(): void {
    this.cancelPending();
    for (const off of this.tabOffs.splice(0)) off();
  }

  handleIntent(intent: NavIntent): void {
    const direction = intent === 'up' || intent === 'down' || intent === 'left' || intent === 'right';
    // A following direction is the most honest observation point for the previous press: sample
    // before this one can move focus. Other actions make the old outcome ambiguous, so discard it.
    if (direction) this.settlePending(); else this.cancelPending();
    if (intent === 'menu') return void this.menuCb?.();
    if (intent === 'search') return void this.searchCb?.();
    // Bumpers switch tabs behind the page, never behind an open dialog or menu.
    if (intent === 'tabNext') return void (this.deps.modalOpen() || dispatchTab(1));
    if (intent === 'tabPrev') return void (this.deps.modalOpen() || dispatchTab(-1));
    if (intent.startsWith('scroll') || intent === 'pageUp' || intent === 'pageDown') {
      if (!this.deps.modalOpen()) scrollForIntent(intent as ScrollIntent);
      return;
    }
    const key = KEY_FOR[intent];
    if (!key) return;
    const before = direction ? this.deps.getFocus() : null;
    const beforeElement = direction ? this.deps.focusedElement() : null;
    const modalWasOpen = direction && this.deps.modalOpen();
    this.target.dispatchEvent(new KeyboardEvent('keydown', { key, code: controllerCode(key), bubbles: true, cancelable: true }));
    this.target.dispatchEvent(new KeyboardEvent('keyup', { key, code: controllerCode(key), bubbles: true }));
    if (direction && !modalWasOpen && typeof before === 'string' && before.length > 0 && beforeElement) {
      const pending = {
        intent, focusKey: before, focusElement: beforeElement, timer: undefined as unknown,
      };
      pending.timer = this.deps.setTimeout(() => {
        if (this.pending === pending) this.settlePending();
      }, FOCUS_SETTLE_MS);
      this.pending = pending;
    }
  }
}
