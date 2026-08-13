export interface TokenDeps {
  /** `process.env.LOADKIT_DIAGNOSTICS_TOKEN`, or whatever the caller has. */
  env: string | undefined;
  /** The contents of `<userData>/diagnostics-token`, or null if there is no such file. May throw;
   *  a token that cannot be read is treated as no token. */
  readTokenFile(): string | null;
}

/**
 * Where a device's diagnostics token comes from: the environment, or failing that a file in
 * `userData`.
 *
 * The file exists because the target device is a Steam Machine in Game Mode - no terminal, the
 * app launched from a Steam shortcut. "Set it in its environment" is not a thing an operator can
 * actually do there: Steam launch options are the only obvious route and Steam Cloud overwrites
 * them (see CLAUDE.md's SteamOS notes). `scp` of one file is trivial by comparison.
 *
 * The inert-without-token guarantee is unchanged and is the reason for every guard here: an
 * unreadable file, a missing file, an empty file, and a whitespace-only file all mean NO TOKEN,
 * which means the reporter never constructs a request. Reading must never throw - this runs
 * during app startup.
 */
export function resolveDiagnosticsToken(deps: TokenDeps): string | undefined {
  const fromEnv = deps.env?.trim();
  if (fromEnv) return fromEnv;
  try {
    // Trimmed because the value arrives via a text file an operator edited or `scp`'d, and a
    // trailing newline is the normal state of such a file - the same class of bug as the
    // quote-stripping the deploy already does for env files.
    const fromFile = deps.readTokenFile()?.trim();
    return fromFile ? fromFile : undefined;
  } catch {
    return undefined;
  }
}
