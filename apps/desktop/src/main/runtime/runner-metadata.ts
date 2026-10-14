import { GE_PROTON_RUNNER_RELEASE, UMU_RUNNER_RELEASE } from './registry';

/** Presentation and capability data for runner releases. Kept out of the manifests, whose digests existing installs pin. */
export interface RunnerMetadata {
  releaseId: string;
  label: string;
  protonVersion: string;
  /** Downgrade comparator: higher means newer Wine/Proton. */
  order: number;
  capabilities: readonly string[];
  interim?: { removeWhen: string };
}

export const RUNNER_METADATA: readonly RunnerMetadata[] = Object.freeze([
  Object.freeze({ releaseId: UMU_RUNNER_RELEASE.releaseId, label: 'UMU-Proton 10.0-4', protonVersion: '10.0-4', order: 1000, capabilities: Object.freeze([]) }),
  Object.freeze({
    releaseId: GE_PROTON_RUNNER_RELEASE.releaseId, label: 'GE-Proton 11-9', protonVersion: 'GE-Proton11-9', order: 1109,
    capabilities: Object.freeze(['fsr4-upgrade']),
    interim: Object.freeze({ removeWhen: 'Runner builds are delivered by the signed catalog (piece 2b).' }),
  }),
]);

export function runnerMetadata(releaseId: string): RunnerMetadata | undefined {
  return RUNNER_METADATA.find(entry => entry.releaseId === releaseId);
}
