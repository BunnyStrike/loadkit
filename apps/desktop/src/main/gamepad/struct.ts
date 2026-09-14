// Parses the fixed-size `struct input_event` records evdev writes to /dev/input/eventN.
//
// On x86-64 (our target hardware) that struct is 24 bytes: a `struct timeval` (two 64-bit
// fields, tv_sec + tv_usec) followed by `type` (u16), `code` (u16), `value` (i32) — all
// little-endian. This is NOT portable to 32-bit kernels (there `timeval` is two 32-bit fields,
// giving a 16-byte struct); Loadkit's Linux targets (Steam Machine, Steam Deck, Bazzite desktop)
// are all x86-64/aarch64 running 64-bit kernels, so this is the only layout that matters here.
export const INPUT_EVENT_SIZE = 24;

export interface RawInputEvent {
  tvSec: number;
  tvUsec: number;
  type: number;
  code: number;
  value: number;
}

/** Decodes exactly one `input_event` struct starting at `offset`. Caller must ensure at least
 *  INPUT_EVENT_SIZE bytes are available from `offset` — this never throws on the bytes
 *  themselves (any 24 bytes decode to *some* set of numbers), it can only throw if `offset` runs
 *  the read past the buffer's end, which InputEventStreamParser.feed() guards against. */
export function decodeInputEvent(buf: Buffer, offset: number): RawInputEvent {
  return {
    tvSec: Number(buf.readBigUInt64LE(offset)),
    tvUsec: Number(buf.readBigUInt64LE(offset + 8)),
    type: buf.readUInt16LE(offset + 16),
    code: buf.readUInt16LE(offset + 18),
    value: buf.readInt32LE(offset + 20),
  };
}

/**
 * Buffers evdev reads and yields whole decoded events, one struct at a time. Exists because a
 * single `data` chunk from a device read stream is not guaranteed to end on a 24-byte boundary
 * (Node's internal read buffer size has no relationship to the struct size) — without buffering,
 * a split struct would either throw (reading past the chunk) or silently decode garbage.
 *
 * Note on evdev's own read() behavior (why this class exists, not why it's needed for OUR
 * buffering): the kernel driver rejects a read() whose requested count is smaller than
 * sizeof(input_event) with -EINVAL, and otherwise always returns whole structs — it never hands
 * back a partial one within a single successful read(). That kernel guarantee does NOT extend to
 * how a Node Readable stream chunks bytes across `data` events for the *consumer*, so this parser
 * still buffers defensively across chunk boundaries.
 */
export class InputEventStreamParser {
  private pending: Buffer = Buffer.alloc(0);

  /** Feed a raw chunk read from the device; returns every complete event now decodable,
   *  buffering any trailing partial struct for the next call. */
  feed(chunk: Buffer): RawInputEvent[] {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    const events: RawInputEvent[] = [];
    let offset = 0;
    while (offset + INPUT_EVENT_SIZE <= this.pending.length) {
      events.push(decodeInputEvent(this.pending, offset));
      offset += INPUT_EVENT_SIZE;
    }
    this.pending = offset > 0 ? this.pending.subarray(offset) : this.pending;
    return events;
  }
}
