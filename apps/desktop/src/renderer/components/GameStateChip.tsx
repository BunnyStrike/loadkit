import type { ReactNode } from 'react';
import { StatusChip } from '@novalite/rig-ui';
import type { StatusTone } from '@novalite/rig-ui';

/** The applied-fix states GameDetails badges a recipe with. */
export type GameState = 'installed' | 'removed-since-applied' | 'partly-installed' | 'waiting-first-launch' | 'finishing-fix';

export function gameStateTone(state: GameState): StatusTone {
  switch (state) {
    case 'installed': return 'success';
    case 'removed-since-applied':
    case 'partly-installed': return 'warn';
    case 'waiting-first-launch':
    case 'finishing-fix': return 'info';
  }
}

export function GameStateChip({ state, children }: { state: GameState; children: ReactNode }) {
  return <StatusChip tone={gameStateTone(state)}>{children}</StatusChip>;
}
