import { describe, it, expect, vi } from 'vitest';
import { InputBridge } from './InputBridge';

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
});
