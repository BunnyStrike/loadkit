import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollForIntent } from './controllerScroll';

describe('controller scrolling', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('scrolls down by a positive fraction without changing focus', () => {
    document.body.innerHTML = '<main data-scroll-viewport><button class="is-focused"></button></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    Object.defineProperties(viewport, { clientHeight: { value: 500 }, scrollHeight: { value: 1000 } });
    viewport.scrollBy = vi.fn();
    const focused = document.querySelector('.is-focused');
    expect(scrollForIntent('scrollDown')).toBe(true);
    expect(viewport.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 80 }));
    expect(document.querySelector('.is-focused')).toBe(focused);
  });

  it('pages by one viewport with the correct sign', () => {
    document.body.innerHTML = '<main data-scroll-viewport></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    Object.defineProperty(viewport, 'clientHeight', { value: 600 });
    viewport.scrollBy = vi.fn();
    scrollForIntent('pageUp');
    expect(viewport.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: -600 }));
  });

  it('uses the focused shelf track for horizontal scrolling', () => {
    document.body.innerHTML = '<main data-scroll-viewport><div data-shelf-track><button class="is-focused"></button></div></main>';
    const track = document.querySelector('[data-shelf-track]') as HTMLElement;
    Object.defineProperties(track, { clientWidth: { value: 400 }, scrollWidth: { value: 900 } });
    track.scrollBy = vi.fn();
    scrollForIntent('scrollRight');
    expect(track.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: 64 }));
  });

  it('forces instant scrolling under reduced motion, overriding shelf scroll-smooth CSS', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    document.body.innerHTML = '<main data-scroll-viewport></main>';
    const viewport = document.querySelector('main') as HTMLElement;
    Object.defineProperty(viewport, 'clientHeight', { value: 500 });
    viewport.scrollBy = vi.fn();
    scrollForIntent('scrollDown');
    expect(viewport.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }));
    vi.unstubAllGlobals();
  });
});
