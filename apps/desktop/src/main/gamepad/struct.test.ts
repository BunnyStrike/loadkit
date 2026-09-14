import { describe, it, expect } from 'vitest';
import { decodeInputEvent, InputEventStreamParser, INPUT_EVENT_SIZE } from './struct';

/** Builds one raw 24-byte `input_event` buffer, little-endian, matching the x86-64 layout:
 *  tv_sec(u64) + tv_usec(u64) + type(u16) + code(u16) + value(i32). */
function encodeEvent(opts: { tvSec?: number; tvUsec?: number; type: number; code: number; value: number }): Buffer {
  const buf = Buffer.alloc(INPUT_EVENT_SIZE);
  buf.writeBigUInt64LE(BigInt(opts.tvSec ?? 0), 0);
  buf.writeBigUInt64LE(BigInt(opts.tvUsec ?? 0), 8);
  buf.writeUInt16LE(opts.type, 16);
  buf.writeUInt16LE(opts.code, 18);
  buf.writeInt32LE(opts.value, 20);
  return buf;
}

describe('decodeInputEvent', () => {
  it('decodes a well-formed 24-byte event', () => {
    const buf = encodeEvent({ tvSec: 1000, tvUsec: 42, type: 1, code: 0x130, value: 1 });
    expect(buf.length).toBe(24);
    const evt = decodeInputEvent(buf, 0);
    expect(evt).toEqual({ tvSec: 1000, tvUsec: 42, type: 1, code: 0x130, value: 1 });
  });

  it('decodes a negative i32 value (e.g. a d-pad/stick axis at its negative extreme)', () => {
    const buf = encodeEvent({ type: 3, code: 0x10, value: -1 });
    expect(decodeInputEvent(buf, 0).value).toBe(-1);
  });
});

describe('InputEventStreamParser', () => {
  it('decodes a single well-formed event fed as one chunk', () => {
    const parser = new InputEventStreamParser();
    const events = parser.feed(encodeEvent({ type: 1, code: 0x130, value: 1 }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 1, code: 0x130, value: 1 });
  });

  it('decodes two concatenated events from a single chunk', () => {
    const parser = new InputEventStreamParser();
    const a = encodeEvent({ type: 1, code: 0x130, value: 1 });
    const b = encodeEvent({ type: 1, code: 0x130, value: 0 });
    const events = parser.feed(Buffer.concat([a, b]));
    expect(events).toHaveLength(2);
    expect(events[0].value).toBe(1);
    expect(events[1].value).toBe(0);
  });

  it('buffers a partial read and completes it on the next chunk', () => {
    const parser = new InputEventStreamParser();
    const full = encodeEvent({ type: 3, code: 0x00, value: 20000 });
    const firstHalf = full.subarray(0, 10);
    const secondHalf = full.subarray(10);

    const fromFirst = parser.feed(firstHalf);
    expect(fromFirst).toHaveLength(0); // not enough bytes yet — must not throw or guess

    const fromSecond = parser.feed(secondHalf);
    expect(fromSecond).toHaveLength(1);
    expect(fromSecond[0]).toMatchObject({ type: 3, code: 0x00, value: 20000 });
  });

  it('buffers a split boundary that lands mid-event across three chunks with a trailing full event', () => {
    const parser = new InputEventStreamParser();
    const e1 = encodeEvent({ type: 1, code: 0x131, value: 1 });
    const e2 = encodeEvent({ type: 1, code: 0x131, value: 0 });
    const combined = Buffer.concat([e1, e2]); // 48 bytes

    const first = parser.feed(combined.subarray(0, 20)); // splits mid e1
    expect(first).toHaveLength(0);
    const second = parser.feed(combined.subarray(20));
    const all = [...first, ...second];
    expect(all).toHaveLength(2);
    expect(all[0].value).toBe(1);
    expect(all[1].value).toBe(0);
  });

  it('does not throw on garbage shorter than one struct', () => {
    const parser = new InputEventStreamParser();
    expect(() => parser.feed(Buffer.from([1, 2, 3]))).not.toThrow();
    expect(parser.feed(Buffer.from([1, 2, 3]))).toHaveLength(0);
  });

  it('does not throw on garbage that happens to be exactly one struct long', () => {
    const parser = new InputEventStreamParser();
    const garbage = Buffer.alloc(INPUT_EVENT_SIZE, 0xff);
    let events: ReturnType<typeof parser.feed> = [];
    expect(() => { events = parser.feed(garbage); }).not.toThrow();
    // It decodes to SOME numbers (garbage in, garbage out) — the contract is "does not throw",
    // not "produces meaningful output".
    expect(events).toHaveLength(1);
  });
});
