import type { EffectiveProfile, LayerError, ProfileLayer } from './launch-profile';

export type LaunchProfileStore = 'gog' | 'epic';
export type UserLayerInput = Omit<ProfileLayer, 'source' | 'confirmedDowngrade'>;

/** What the panel needs about one managed installation's launch settings. Contains no paths, argv or credentials. */
export interface LaunchProfileView {
  installationId: string;
  effective: EffectiveProfile;
  userLayer: Omit<ProfileLayer, 'source'> | null;
  /** Empty when the installation cannot choose a runner (native, or a legacy layout). */
  runners: { id: string; label: string; capabilities: string[]; interim: boolean; current: boolean; downgrade: boolean;
    /** Size of this build's Proton download, from its release manifest. Absent when unknown. */
    downloadBytes?: number }[];
  /** The build the next Play will switch to: the one in force (the player's choice, a recipe's, or the default after a
   *  reset) when it is not the installed one. Absent when no switch is waiting. */
  pendingRunner?: string;
  /** Fixed wording when the runner picker must be disabled. */
  runnerPickerDisabled?: string;
  toggles: { id: string; label: string; supported: boolean; on: boolean; source: string }[];
  /** Set when the Proton build the next Play uses knows this game, or may know it because a switch is pending (`hasFix` absent).
   *  `hasFix` is false when the build lists the game without a fix script. The matching toggle is listed only when this is set. */
  communityFix?: { hasFix?: boolean };
  notice?: 'corrupt-reset' | 'runner-unavailable' | 'runner-busy' | 'runner-switch-cancelled' | 'runner-downgrade-blocked' | 'profile-unavailable';
  /** False while the game runs or an install/repair is active. */
  editable: boolean;
}

export type LaunchProfileSetResult =
  | { ok: true; view: LaunchProfileView }
  | { ok: false; code: 'invalid' | 'downgrade' | 'busy' | 'not-found' | 'unavailable'; message: string; errors?: LayerError[] };

export interface LaunchProfileApi {
  /** `installDir` (the folder the panel is showing) picks the right installation when a game has more than one. */
  view(store: LaunchProfileStore, gameId: string, installDir?: string): Promise<LaunchProfileView | null>;
  setUser(store: LaunchProfileStore, gameId: string, layer: UserLayerInput | null, options?: { allowDowngrade?: boolean }, installDir?: string): Promise<LaunchProfileSetResult>;
}
