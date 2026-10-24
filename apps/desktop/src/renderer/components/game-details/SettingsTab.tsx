import { FocusButton } from '../FocusButton';
import { LaunchSettings } from '../../screens/LaunchSettings';

/** The Settings tab: this game's own settings. Launch settings (Proton build, arguments) for
 *  GOG and Epic games, and the Automatic fixes switch. Behaviour is unchanged; only placement. */
export function SettingsTab({ launch, automaticFixes }: {
  /** Present for GOG / Epic games. `key` is set by the caller so a different game remounts it. */
  launch?: { store: 'gog' | 'epic'; gameId: string; installDir: string; focusFirstControlFrom?: string; onFocusedFirstControl: () => void };
  automaticFixes?: { enabled: boolean; onChange: (next: boolean) => void };
}) {
  if (!launch && !automaticFixes) {
    return <p className="mt-5 text-[0.88em] text-muted">There is nothing to change for this game yet.</p>;
  }
  return (
    <div className="mt-5 space-y-5">
      {automaticFixes ? (
        <FocusButton focusKey="game-details::automatic-fixes" variant="secondary" pressed={automaticFixes.enabled}
          onPress={() => automaticFixes.onChange(!automaticFixes.enabled)}>
          Automatic fixes: {automaticFixes.enabled ? 'On' : 'Off'}
        </FocusButton>
      ) : null}
      {launch ? (
        <LaunchSettings store={launch.store} gameId={launch.gameId} installDir={launch.installDir}
          focusFirstControlFrom={launch.focusFirstControlFrom} onFocusedFirstControl={launch.onFocusedFirstControl} />
      ) : null}
    </div>
  );
}
