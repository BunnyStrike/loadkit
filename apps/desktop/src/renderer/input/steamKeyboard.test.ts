import { describe, it, expect, vi, afterEach } from 'vitest';
import { wantsSteamKeyboard, watchTextFields } from './steamKeyboard';

const field = (html: string) => {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
};
afterEach(() => { document.body.innerHTML = ''; });

describe('wantsSteamKeyboard', () => {
  it('asks for a text field focused by pad', () => {
    expect(wantsSteamKeyboard(field('<input />'), 'gamepad')).toBe(true);
    expect(wantsSteamKeyboard(field('<input type="email" />'), 'gamepad')).toBe(true);
    expect(wantsSteamKeyboard(field('<textarea></textarea>'), 'gamepad')).toBe(true);
  });
  it('does not ask for a mouse or keyboard user', () => {
    expect(wantsSteamKeyboard(field('<input />'), 'mouse')).toBe(false);
    expect(wantsSteamKeyboard(field('<input />'), 'keyboard')).toBe(false);
  });
  it('does not ask for something that is not a text field, or one with its own keyboard', () => {
    expect(wantsSteamKeyboard(field('<button></button>'), 'gamepad')).toBe(false);
    expect(wantsSteamKeyboard(field('<input type="checkbox" />'), 'gamepad')).toBe(false);
    expect(wantsSteamKeyboard(field('<input disabled />'), 'gamepad')).toBe(false);
    expect(wantsSteamKeyboard(field('<input data-own-keyboard="true" />'), 'gamepad')).toBe(false);
  });
});

describe('watchTextFields', () => {
  it('opens on focus and stops when told to', () => {
    const input = field('<input />') as HTMLInputElement;
    const open = vi.fn();
    const stop = watchTextFields(document, { modality: () => 'gamepad', open });
    input.focus();
    expect(open).toHaveBeenCalledTimes(1);
    input.blur();
    stop();
    input.focus();
    expect(open).toHaveBeenCalledTimes(1);
  });
});
