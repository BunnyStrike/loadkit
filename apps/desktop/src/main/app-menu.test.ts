import { describe, it, expect, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { buildAppMenuTemplate } from './app-menu';

const callbacks = () => ({ onBigPicture: vi.fn(), onOpenSite: vi.fn() });

function submenuOf(items: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions[] {
  const found = items.find((i) => i.label === label);
  expect(found).toBeTruthy();
  expect(Array.isArray(found?.submenu)).toBe(true);
  return found!.submenu as MenuItemConstructorOptions[];
}

describe('buildAppMenuTemplate', () => {
  it.each(['linux', 'win32'] as const)('fullscreen on %s stays chromeless', (platform) => {
    expect(buildAppMenuTemplate(false, callbacks(), platform)).toBeNull();
  });

  it.each([true, false])('keeps native editing commands on macOS with windowed=%s', (windowed) => {
    const template = buildAppMenuTemplate(windowed, callbacks(), 'darwin');
    expect(template).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'editMenu' })]));
  });

  it('windowed:true → a non-null template with Loadkit/Edit/View/Help top-level menus', () => {
    const template = buildAppMenuTemplate(true, callbacks());
    expect(template).not.toBeNull();
    const labels = template!.map((i) => i.label);
    expect(labels).toEqual(['Loadkit', 'Edit', 'View', 'Help']);
  });

  it('Loadkit submenu has a Quit item with role "quit"', () => {
    const template = buildAppMenuTemplate(true, callbacks())!;
    const loadkitMenu = submenuOf(template, 'Loadkit');
    expect(loadkitMenu.some((i) => i.role === 'quit')).toBe(true);
  });

  it('View submenu has reload (role) and a Big Picture item wired to onBigPicture', () => {
    const cb = callbacks();
    const template = buildAppMenuTemplate(true, cb)!;
    const viewMenu = submenuOf(template, 'View');
    expect(viewMenu.some((i) => i.role === 'reload')).toBe(true);
    const bigPicture = viewMenu.find((i) => i.label === 'Big Picture');
    expect(bigPicture).toBeTruthy();
    expect(typeof bigPicture?.click).toBe('function');
    (bigPicture!.click as () => void)();
    expect(cb.onBigPicture).toHaveBeenCalledTimes(1);
    expect(cb.onOpenSite).not.toHaveBeenCalled();
  });

  it('Help submenu has a "Loadkit site" item wired to onOpenSite', () => {
    const cb = callbacks();
    const template = buildAppMenuTemplate(true, cb)!;
    const helpMenu = submenuOf(template, 'Help');
    const siteItem = helpMenu.find((i) => i.label === 'Loadkit site');
    expect(siteItem).toBeTruthy();
    expect(typeof siteItem?.click).toBe('function');
    (siteItem!.click as () => void)();
    expect(cb.onOpenSite).toHaveBeenCalledTimes(1);
    expect(cb.onBigPicture).not.toHaveBeenCalled();
  });
});
