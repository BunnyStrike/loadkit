import { describe, it, expect, vi } from 'vitest';
import { InputBridge } from './InputBridge';
import { FOCUS_SETTLE_MS } from './navTrace';

describe('InputBridge', () => {
  it('dispatches ArrowRight keydown for a right intent', () => {
    const target = new EventTarget();
    const keys: string[] = [];
    target.addEventListener('keydown', (e) => keys.push((e as KeyboardEvent).key));
    new InputBridge(target).handleIntent('right');
    expect(keys).toEqual(['ArrowRight']);
  });
  it('maps confirm->Enter and back->Escape', () => {
    const target = new EventTarget();
    const keys: string[] = [];
    target.addEventListener('keydown', (e) => keys.push((e as KeyboardEvent).key));
    const b = new InputBridge(target);
    b.handleIntent('confirm'); b.handleIntent('back');
    expect(keys).toEqual(['Enter', 'Escape']);
  });
  it('routes menu + tab intents to callbacks, not keys', () => {
    const target = new EventTarget();
    const keys: string[] = [];
    target.addEventListener('keydown', (e) => keys.push((e as KeyboardEvent).key));
    const b = new InputBridge(target);
    const menu = vi.fn(); const tab = vi.fn();
    b.onMenu(menu); b.onTab(tab);
    b.handleIntent('menu'); b.handleIntent('tabNext'); b.handleIntent('tabPrev');
    expect(menu).toHaveBeenCalledOnce();
    expect(tab).toHaveBeenNthCalledWith(1, 1);
    expect(tab).toHaveBeenNthCalledWith(2, -1);
    expect(keys).toEqual([]);
  });

  it('falls back to scrolling only when directional focus remains unchanged', () => {
    document.body.innerHTML = '<main data-scroll-viewport><button class="is-focused"></button></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    const focusElement = document.querySelector('button')!;
    Object.defineProperties(viewport, { clientHeight: { value: 500 }, scrollHeight: { value: 1000 } });
    viewport.scrollBy = vi.fn();
    let focus = 'a';
    const timers: (() => void)[] = [];
    const target = new EventTarget();
    const bridge = new InputBridge(target, {
      getFocus: () => focus,
      setTimeout: (cb: () => void) => { timers.push(cb); return 0; },
      clearTimeout: () => undefined,
      focusedElement: () => focusElement,
      modalOpen: () => false,
    });
    bridge.handleIntent('down');
    expect(timers).toHaveLength(1);
    timers.shift()?.();
    expect(viewport.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 200 }));

    vi.mocked(viewport.scrollBy).mockClear();
    bridge.handleIntent('down');
    focus = 'b';
    timers.shift()?.();
    expect(viewport.scrollBy).not.toHaveBeenCalled();
    expect(FOCUS_SETTLE_MS).toBe(350);
  });

  it('does not fallback-scroll when a modal consumed the direction', () => {
    document.body.innerHTML = '<main data-scroll-viewport></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    viewport.scrollBy = vi.fn();
    const setTimeout = vi.fn();
    const bridge = new InputBridge(new EventTarget(), {
      getFocus: () => 'same', setTimeout, clearTimeout: vi.fn(),
      focusedElement: () => null, modalOpen: () => true,
    });
    bridge.handleIntent('down');
    expect(setTimeout).not.toHaveBeenCalled();
    expect(viewport.scrollBy).not.toHaveBeenCalled();
  });

  it('does not misattribute rapid opposite navigation that returns to the original key', () => {
    document.body.innerHTML = '<main data-scroll-viewport><button id="a" class="is-focused"></button><button id="b"></button></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    viewport.scrollBy = vi.fn();
    let focus = 'a';
    let element = document.querySelector('#a')!;
    const timers: (() => void)[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (event) => {
      focus = (event as KeyboardEvent).key === 'ArrowDown' ? 'b' : 'a';
      element = document.querySelector(`#${focus}`)!;
    });
    const bridge = new InputBridge(target, {
      getFocus: () => focus,
      focusedElement: () => element,
      setTimeout: (cb) => { timers.push(cb); return cb; },
      clearTimeout: () => undefined,
      modalOpen: () => false,
    });
    bridge.handleIntent('down'); // a -> b; the next intent settles this before it can be confused by b -> a
    bridge.handleIntent('up');
    timers.forEach((cb) => cb());
    expect(focus).toBe('a');
    expect(viewport.scrollBy).not.toHaveBeenCalled();
  });

  it('drops pending fallback when a menu opens before settle', () => {
    document.body.innerHTML = '<main data-scroll-viewport><button class="is-focused"></button></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    viewport.scrollBy = vi.fn();
    const element = document.querySelector('button')!;
    let modal = false;
    let settle: () => void = () => undefined;
    const bridge = new InputBridge(new EventTarget(), {
      getFocus: () => 'same', focusedElement: () => element,
      setTimeout: (cb) => { settle = cb; return cb; }, clearTimeout: () => undefined,
      modalOpen: () => modal,
    });
    bridge.handleIntent('down');
    modal = true;
    settle();
    expect(viewport.scrollBy).not.toHaveBeenCalled();
  });

  it('does not fire stale fallback after route replacement or disposal', () => {
    document.body.innerHTML = '<main data-scroll-viewport><button class="is-focused"></button></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    viewport.scrollBy = vi.fn();
    let element = document.querySelector('button')!;
    const timers: (() => void)[] = [];
    const clearTimeout = vi.fn();
    const bridge = new InputBridge(new EventTarget(), {
      getFocus: () => 'same', focusedElement: () => element,
      setTimeout: (cb) => { timers.push(cb); return cb; }, clearTimeout,
      modalOpen: () => false,
    });
    bridge.handleIntent('down');
    document.querySelector('button')!.remove();
    element = document.createElement('button'); // same logical key on another route, different node
    document.querySelector('main')!.appendChild(element);
    timers.shift()?.();
    expect(viewport.scrollBy).not.toHaveBeenCalled();

    bridge.handleIntent('down');
    bridge.dispose();
    timers.shift()?.();
    expect(clearTimeout).toHaveBeenCalled();
    expect(viewport.scrollBy).not.toHaveBeenCalled();
  });

  it('does not schedule fallback without a stable visible focused element', () => {
    const setTimeout = vi.fn();
    const bridge = new InputBridge(new EventTarget(), {
      getFocus: () => null, focusedElement: () => null, setTimeout,
      clearTimeout: vi.fn(), modalOpen: () => false,
    });
    bridge.handleIntent('down');
    expect(setTimeout).not.toHaveBeenCalled();
  });

  it('suppresses direct stick and trigger scrolling while a modal is open', () => {
    document.body.innerHTML = '<main data-scroll-viewport></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    viewport.scrollBy = vi.fn();
    const bridge = new InputBridge(new EventTarget(), {
      getFocus: () => null, focusedElement: () => null, setTimeout: vi.fn(),
      clearTimeout: vi.fn(), modalOpen: () => true,
    });
    bridge.handleIntent('scrollDown');
    bridge.handleIntent('pageDown');
    expect(viewport.scrollBy).not.toHaveBeenCalled();
  });

  it('routes the search intent to onSearch and dispatches no key', () => {
    const target = new EventTarget();
    const keys: string[] = [];
    target.addEventListener('keydown', (e) => keys.push((e as KeyboardEvent).key));
    const bridge = new InputBridge(target, {
      getFocus: () => null, setTimeout: () => 0, clearTimeout: () => {},
      focusedElement: () => null, modalOpen: () => false,
    });
    const onSearch = vi.fn();
    bridge.onSearch(onSearch);
    bridge.handleIntent('search');
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(keys).toEqual([]);
  });
});
