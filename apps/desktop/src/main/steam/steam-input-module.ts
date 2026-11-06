// SteamOS sets GTK_IM_MODULE=Steam for what Steam launches. That module (/usr/lib/gtk-3.0/3.0.0/immodules/im-steam.so) runs
// `steam -if-running steam://open/keyboard` whenever a text field's input state changes. Measured on the Steam Machine,
// 2026-11-06: Y opened the search box and the keyboard, B closed the keyboard, and the next B closed the empty box and opened
// the keyboard again, with no field left to type in. A pad Steam doesn't wrap can't close that keyboard at all.
//
// So Loadkit drops the module for itself and asks for the keyboard when a pad needs it (steam://open/keyboard). Typing still
// works without the module: Steam's keyboard reached the search box when tried. What Loadkit starts gets the module back.
//
// main/index.ts imports this first, so it runs before Electron reads the variable.

const STEAM_MODULE = /^steam$/i;

export function takeSteamInputModule(env: NodeJS.ProcessEnv): string | null {
  const module = env['GTK_IM_MODULE'];
  if (!module || !STEAM_MODULE.test(module)) return null;
  delete env['GTK_IM_MODULE'];
  return module;
}

/** What a child process should inherit, given what `takeSteamInputModule` took. */
export function envWithSteamInputModule(env: NodeJS.ProcessEnv, module: string | null): NodeJS.ProcessEnv {
  return module ? { ...env, GTK_IM_MODULE: module } : env;
}

export const STEAM_KEYBOARD_URL = 'steam://open/keyboard';

/** Opens Steam's keyboard only under Steam's session, and only if a Steam pad exists to work it and close it again. */
export function shouldOpenSteamKeyboard(deps: { module: string | null; steamPadOpen: boolean }): boolean {
  return deps.module !== null && deps.steamPadOpen;
}

const taken = takeSteamInputModule(process.env);
export const steamInputModule = (): string | null => taken;
/** process.env for a game or app Loadkit starts. */
export const childProcessEnv = (): NodeJS.ProcessEnv => envWithSteamInputModule(process.env, taken);
