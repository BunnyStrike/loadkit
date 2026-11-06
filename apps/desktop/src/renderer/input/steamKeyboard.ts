// Loadkit runs without SteamOS's input module (see main/steam/steam-input-module.ts), so a text field that takes focus by
// pad asks for Steam's keyboard itself. A mouse or a real keyboard user doesn't want it. A field marked `data-own-keyboard`
// has Loadkit's own on-screen keyboard (sign-in).
import type { InputModality } from '../../shared/types';

const NOT_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

export function wantsSteamKeyboard(el: EventTarget | null, modality: InputModality): boolean {
  if (modality !== 'gamepad' || !(el instanceof HTMLElement)) return false;
  if (el.dataset['ownKeyboard'] === 'true') return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  return el instanceof HTMLInputElement && !NOT_TEXT.has(el.type) && !el.readOnly && !el.disabled;
}

/** Asks for the keyboard each time a text field takes focus by pad. Returns the stop function. */
export function watchTextFields(doc: Document, deps: { modality(): InputModality; open(): void }): () => void {
  const onFocus = (e: FocusEvent) => { if (wantsSteamKeyboard(e.target, deps.modality())) deps.open(); };
  doc.addEventListener('focusin', onFocus);
  return () => doc.removeEventListener('focusin', onFocus);
}
