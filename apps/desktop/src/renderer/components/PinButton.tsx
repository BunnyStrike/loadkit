import { usePinnedGames } from '../lib/usePinnedGames';
import { FocusButton } from './FocusButton';

/** Pin / Unpin for one game on its details page. Its label comes only from the list main delivers,
 *  so a refused pin leaves it as it was and the short notice says why nothing changed. */
export function PinButton({ gameKey }: { gameKey: string }) {
  const pins = usePinnedGames();
  const pinned = pins.keySet.has(gameKey);
  return (
    <>
      <FocusButton focusKey="game-details::pin" variant="secondary" testId="game-details-pin"
        onPress={() => { void pins.setPinned(gameKey, !pinned); }}>
        {pinned ? 'Unpin' : 'Pin'}
      </FocusButton>
      {pins.notice && <span role="status" className="text-[0.8em] text-muted">{pins.notice}</span>}
    </>
  );
}
