/** A launch that must not start (a Proton build switch the player asked for did not happen). The message is a fixed,
 *  player-facing sentence and is the only thing that crosses to the renderer; nothing from the filesystem, network or
 *  journal is ever put in it. */
export class LaunchBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LaunchBlockedError';
  }
}
