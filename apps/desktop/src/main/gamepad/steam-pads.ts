// One physical pad, two nodes: when Steam Input wraps a pad it keeps the raw evdev node and adds a virtual
// "Microsoft X-Box 360 pad N" (28de:11ff) carrying the same presses through the user's Steam mapping. Reading both
// acts on one press twice when the two disagree: on the Steam Machine a fake DualSense's X read as `altAction` raw and
// `back` on Steam's pad, and a Switch Pro's B as `back` raw and `confirm` on Steam's pad, which relaunched a game.
//
// sysfs can't link the two (Steam's pads have empty phys and uniq), but Steam says which pads it wraps. A process it
// launches has SteamVirtualGamepadInfo, naming a file with one `[slot N]` per wrapped pad. Measured 2026-11-06, with a
// fake DualSense plugged in: `[slot 0]`, `name=PS5 Controller`, `VID=0x054c`, `PID=0x0ce6`. The file is empty with no pad.

/** Steam Input's virtual pad. */
const STEAM_VIRTUAL = '28de:11ff';

const idOf = (vendor: string, product: string) => `${vendor.toLowerCase()}:${product.toLowerCase()}`;

/** The `vendor:product` of every pad in Steam's slot file, as lowercase hex without the 0x. */
export function parseSteamPads(text: string): Set<string> {
  const pads = new Set<string>();
  for (const slot of text.split(/^\[slot \d+\]\s*$/m).slice(1)) {
    const vid = /^VID=0x([0-9a-f]{1,4})\s*$/im.exec(slot)?.[1];
    const pid = /^PID=0x([0-9a-f]{1,4})\s*$/im.exec(slot)?.[1];
    if (vid && pid) pads.add(idOf(vid.padStart(4, '0'), pid.padStart(4, '0')));
  }
  return pads;
}

/**
 * Drops the raw node of each pad Steam wraps, so only Steam's copy counts. It carries the user's Steam mapping. With no
 * Steam virtual pad present nothing is dropped, so a stale slot file can't leave a pad with no node at all.
 */
export function withoutWrappedPads<T extends { vendor: string | null; product: string | null }>(
  devices: T[],
  wrapped: ReadonlySet<string>,
): T[] {
  const id = (d: T) => (d.vendor && d.product ? idOf(d.vendor, d.product) : null);
  if (wrapped.size === 0 || !devices.some((d) => id(d) === STEAM_VIRTUAL)) return devices;
  return devices.filter((d) => {
    const it = id(d);
    return it === null || it === STEAM_VIRTUAL || !wrapped.has(it);
  });
}
