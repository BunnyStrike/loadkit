import { CATALOG_UNAVAILABLE_COPY } from '@shared/mods';

/** Words that more than one mod surface says, in one place so they cannot drift apart. */
export const KEYBOARD_MOUSE_NOTE = 'Keyboard and mouse only: this 2006 mod doesn’t support a controller.';
export const notTestedNote = (differs: string[] | undefined): string =>
  `Not tested on your setup yet: ${(differs ?? []).join(', ')} differ from what we tested. It may still work.`;
/** Said, with a way to pick the Steam folder and to try again, when the mods could not be read on a device that runs them. */
export const MODS_UNAVAILABLE = 'Mod information is unavailable. Choose your Steam folder or try again.';
export { CATALOG_UNAVAILABLE_COPY };
