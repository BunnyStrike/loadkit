/** XAUTHORITY names a display-session file, not a provider login credential. */
export function credentialVariable(name: string): boolean {
  return name !== 'XAUTHORITY' && /(token|secret|password|credential|api.?key|private.?key|access.?key|auth|cookie)/i.test(name);
}
const NATIVE_VARIABLES = new Set([
  'HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TZ', 'LANG', 'LANGUAGE', '__CF_USER_TEXT_ENCODING',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'PULSE_SERVER', 'PIPEWIRE_RUNTIME_DIR',
]);
const NATIVE_PREFIXES = ['LC_', 'XDG_', 'STEAM', 'Steam', 'SDL_', 'GAMESCOPE', 'MANGOHUD', 'VK_', '__GL_', 'MTL_'];
/** What a native game gets from the host: only names known to be session, display, audio or graphics settings.
 * A list of names to refuse can't work here: GITHUB_PAT, OPENAI_KEY and DATABASE_URL look like ordinary settings.
 * Anything else a game needs goes in its launch profile. */
export function nativeEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([name, value]) => value !== undefined && !credentialVariable(name)
    && (NATIVE_VARIABLES.has(name) || NATIVE_PREFIXES.some(prefix => name.startsWith(prefix)))));
}
