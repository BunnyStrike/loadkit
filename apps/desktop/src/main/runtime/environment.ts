/** XAUTHORITY names a display-session file, not a provider login credential. */
export function credentialVariable(name: string): boolean {
  return name !== 'XAUTHORITY' && /(token|secret|password|credential|api.?key|private.?key|access.?key|auth|cookie)/i.test(name);
}
/** Native has no engine overrides. Preserve host app/session context, never login secrets. */
export function nativeEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([name, value]) => value !== undefined && !credentialVariable(name)));
}
