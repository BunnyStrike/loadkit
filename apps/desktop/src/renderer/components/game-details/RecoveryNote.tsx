import { useEffect, useState } from 'react';
import { FocusButton } from '../FocusButton';

/** One line on Overview when this game has saved changes that can be restored. The restore controls
 *  themselves live on the Fixes tab; this only says they exist and gets you there. */
export function RecoveryNote({ gameKey, onSee }: { gameKey: string; onSee: () => void }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let active = true;
    void window.loadkit?.listRecipeRecovery?.(gameKey)
      .then((rows) => { if (active) setCount(rows.length); })
      .catch(() => { if (active) setCount(0); });
    return () => { active = false; };
  }, [gameKey]);
  if (count === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-muted">This game has saved changes you can restore.</p>
      <div className="mt-2">
        <FocusButton focusKey="game-details::see-saved-changes" variant="secondary" onPress={onSee}>See saved changes</FocusButton>
      </div>
    </div>
  );
}
