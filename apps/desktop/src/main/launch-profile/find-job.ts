import type { InstallJob } from '../game-install/journal';

/** The installation a launch-settings panel is about: this owner's non-canceled job for the game, in the folder the panel
 *  shows when it names one (two installations of one game never share a panel). A ready job wins over any other state. */
export function pickInstallJob(jobs: readonly InstallJob[], want: { store: 'gog' | 'epic'; owner: string; gameId: string; installDir?: string }): InstallJob | undefined {
  const matching = jobs.filter(job => job.identity.store === want.store && job.identity.loadkitUserId === want.owner
    && job.identity.gameId === want.gameId && job.state !== 'canceled'
    && (want.installDir === undefined || job.identity.installDir === want.installDir));
  return matching.find(job => job.state === 'ready') ?? matching[0];
}
