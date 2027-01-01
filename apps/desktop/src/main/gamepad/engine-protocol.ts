// What loadkit-engine says on its stdout: one JSON object per line (crates/engine/src/protocol.rs). The tests on
// both sides read crates/engine/tests/protocol-v1.jsonl, so neither can change the format alone.
import { z } from 'zod';
import type { NavIntent } from '../../shared/types';

/** The handshake number this app speaks. */
export const ENGINE_PROTOCOL = 1;

const INTENTS = [
  'up', 'down', 'left', 'right', 'confirm', 'back', 'altAction', 'search', 'menu', 'tabPrev', 'tabNext',
  'scrollUp', 'scrollDown', 'scrollLeft', 'scrollRight', 'pageUp', 'pageDown',
] as const satisfies readonly NavIntent[];

const intent = z.enum(INTENTS);
const pad = z.object({ path: z.string(), name: z.string(), vendor: z.string().nullable(), product: z.string().nullable() });

const steamInput = z.object({ appId: z.number().nullable(), url: z.string(), via: z.enum(['steam-pipe', 'steam-cli']), error: z.string().nullable() });

const message = z.union([
  z.object({ id: z.number(), result: z.record(z.string(), z.unknown()) }),
  z.object({ id: z.number(), error: z.object({ code: z.string(), message: z.string() }) }),
  z.object({ event: z.literal('v1.input.intent'), params: z.object({ intent, repeat: z.boolean(), sources: z.array(z.string()), at: z.number() }) }),
  z.object({ event: z.literal('v1.input.devices'), params: z.object({ devices: z.array(pad) }) }),
  z.object({
    event: z.literal('v1.input.state'),
    params: z.object({
      eventsRead: z.number(),
      intentsEmitted: z.number(),
      lastIntent: z.object({ intent, at: z.number() }).nullable(),
      lastEventAt: z.number().nullable(),
      errors: z.number(),
      lastError: z.object({ message: z.string(), at: z.number() }).nullable(),
      rescans: z.number(),
      lastRescanAt: z.number().nullable(),
      staleHoldReleases: z.number(),
      streamEnds: z.number(),
    }),
  }),
  z.object({ event: z.literal('v1.input.held'), params: z.object({ intent, sources: z.array(z.string()), at: z.number() }) }),
  z.object({
    event: z.literal('v1.session.gate'),
    params: z.object({
      held: z.boolean(),
      via: z.enum(['gamescope', 'focus', 'failed']),
      why: z.enum(['steamUi', 'loadkit', 'gameRunning', 'loadkitChild', 'other', 'focus', 'failed']),
    }),
  }),
  z.object({ event: z.literal('v1.session.steamInput'), params: steamInput }),
  z.object({ event: z.literal('v1.engine.log'), params: z.object({ message: z.string() }) }),
]);

export type EngineMessage = z.infer<typeof message>;
export type EnginePad = z.infer<typeof pad>;
export type EngineSteamInput = z.infer<typeof steamInput>;

/** Null for anything this app does not know, such as an event a newer engine added. */
export function parseEngineLine(line: string): EngineMessage | null {
  try {
    const parsed = message.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
