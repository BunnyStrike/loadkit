// Where an evdev press goes: through the game gate to the renderer, with the test channel told its
// fate and which device node(s) it came from. Kept out of main/index.ts (Electron) so it is testable.
import type { NavIntent } from '../../shared/types';
import type { TestChannelEmit } from '../../shared/test-channel';
import { holdForGames } from '../../shared/hold-for-games';
import type { IntentListener } from './reader';

export function routeEvdevIntents(deps: {
  gate: { suspended(): Promise<boolean> };
  forward: (intent: NavIntent) => void;
  emit: TestChannelEmit;
}): IntentListener {
  type Press = { intent: NavIntent; node: string | undefined };
  const report = (p: Press, fate: 'acted' | 'held'): void =>
    deps.emit({ t: 'press', path: 'evdev', intent: p.intent, fate, ...(p.node ? { node: p.node } : {}) });
  const gated = holdForGames<Press>(
    deps.gate,
    (p) => {
      report(p, 'acted');
      deps.forward(p.intent);
    },
    (p) => report(p, 'held'),
  );
  // `node` is every source path, sorted and comma-joined: both nodes when Steam's virtual pad and the
  // raw one it wraps hold the same button, which is still a single press.
  return (intent, sources) => gated({ intent, node: sources.length ? [...sources].sort().join(',') : undefined });
}
