import { LaunchSettings } from '../../screens/LaunchSettings';

/** The Settings tab: this game's own launch settings (Proton build, arguments) for GOG and Epic
 *  games. The tab is only offered when there are settings to show. The caller sets `key` on this
 *  component so a different game remounts it. */
export function SettingsTab({ launch }: {
  launch: { store: 'gog' | 'epic'; gameId: string; installDir: string; focusFirstControlFrom?: string; onFocusedFirstControl: () => void };
}) {
  return (
    <div className="mt-5">
      <LaunchSettings store={launch.store} gameId={launch.gameId} installDir={launch.installDir}
        focusFirstControlFrom={launch.focusFirstControlFrom} onFocusedFirstControl={launch.onFocusedFirstControl} />
    </div>
  );
}
