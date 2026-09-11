import { init, setKeyMap } from '@noriginmedia/norigin-spatial-navigation';

// Keep ordinary DOM keys available to text fields, Tab focus and browser activation.
// Only InputBridge emits these codes; its normal `key` still reaches menus and Back.
export function controllerCode(key: string): string { return `Loadkit${key}`; }
export function initNavigation(): void {
  init({ debug: false, visualDebug: false });
  setKeyMap({
    left: [controllerCode('ArrowLeft')], right: [controllerCode('ArrowRight')],
    up: [controllerCode('ArrowUp')], down: [controllerCode('ArrowDown')],
    enter: [controllerCode('Enter')],
  });
}

export function isEditing(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}
