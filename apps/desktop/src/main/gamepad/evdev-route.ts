// Where an evdev press goes: through the game gate to the renderer. The test channel is told only when the
// gate holds one; the renderer reports what happens to each press it is forwarded (acted, or folded into
// Chromium's copy), so a press is never counted as acted both here and there. The device node(s) travel
// with the intent for that report. Kept out of main/index.ts (Electron) so it is testable.
import type { NavIntent } from '../../shared/types';
import type { TestChannelEmit } from '../../shared/test-channel';
import { holdForGames } from '../../shared/hold-for-games';
import type { IntentListener } from './reader';

export function routeEvdevIntents(deps: {
  gate: { suspended(): Promise<boolean> };
  /** `node` is the sorted, comma-joined source device node(s), when known. */
  forward: (intent: NavIntent, node?: string) => void;
  emit: TestChannelEmit;
}): IntentListener {
  type Press = { intent: NavIntent; node: string | undefined };
  const gated = holdForGames<Press>(
    deps.gate,
    (p) => deps.forward(p.intent, p.node),
    (p) => deps.emit({ t: 'press', path: 'evdev', intent: p.intent, fate: 'held', ...(p.node ? { node: p.node } : {}) }),
  );
  // `node` is every source path, sorted and comma-joined: both nodes when Steam's virtual pad and the
  // raw one it wraps hold the same button, which is still a single press.
  return (intent, sources) => gated({ intent, node: sources.length ? [...sources].sort().join(',') : undefined });
}
