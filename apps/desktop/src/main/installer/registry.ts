import type { Runner } from './types';
import { flatpakRunner } from './flatpak';
import { appImageRunner } from './appimage';

export const RUNNERS: Record<string, Runner> = {
  flatpak: flatpakRunner,
  appimage: appImageRunner,
};

export function getRunner(runnerType: string): Runner | undefined {
  return RUNNERS[runnerType];
}
