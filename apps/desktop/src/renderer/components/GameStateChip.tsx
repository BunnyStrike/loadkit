import type { ReactNode } from 'react';
import { StatusChip } from '@novalite/rig-ui';
import type { StatusTone } from '@novalite/rig-ui';

/** The applied-fix states GameDetails badges a recipe with. */
export type GameState = 'installed' | 'removed-since-applied' | 'partly-installed' | 'waiting-first-launch' | 'finishing-fix';

export type ApplyState = 'installed' | 'removed-since-applied' | 'partly-installed' | 'waiting-first-launch' | 'finishing' | 'not-installed' | 'unknown';

/** The one tone mapping for an applied-fix state, used by every surface that shows one. */
export function applyStatusTone(state: ApplyState): StatusTone {
  switch (state) {
    case 'installed': return 'success';
    case 'removed-since-applied':
    case 'partly-installed': return 'warn';
    case 'waiting-first-launch':
    case 'finishing': return 'info';
    case 'not-installed':
    case 'unknown': return 'neutral';
  }
}

export function gameStateTone(state: GameState): StatusTone {
  return applyStatusTone(state === 'finishing-fix' ? 'finishing' : state);
}

export function GameStateChip({ state, children }: { state: GameState; children: ReactNode }) {
  return <StatusChip tone={gameStateTone(state)}>{children}</StatusChip>;
}
