import type { Runner } from './types';
import { flatpakRunner } from './flatpak';
import { appImageRunner } from './appimage';
import { wingetRunner } from './winget';
import { brewRunner } from './brew';

export const RUNNERS: Record<string, Runner> = {
  flatpak: flatpakRunner,
  appimage: appImageRunner,
  winget: wingetRunner,
  brew: brewRunner,
};

export function getRunner(runnerType: string): Runner | undefined {
  return RUNNERS[runnerType];
}
