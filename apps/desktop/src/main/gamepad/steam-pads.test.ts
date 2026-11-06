import { describe, it, expect } from 'vitest';
import { parseSteamPads, withoutWrappedPads } from './steam-pads';

const SLOT_FILE = `[slot 0]
name=PS5 Controller
VID=0x054c
PID=0x0ce6
handle=0x000954cce68c8184
type=ps5
[slot 1]
name=Xbox 360 Controller
VID=0x045E
PID=0x028E
type=xbox360
`;
const steam = { name: 'steam', vendor: '28de', product: '11ff' };
const dualsense = { name: 'dualsense', vendor: '054c', product: '0ce6' };
const generic = { name: 'generic', vendor: '1234', product: '5678' };

describe('parseSteamPads', () => {
  it('reads every slot, in lowercase', () => {
    expect([...parseSteamPads(SLOT_FILE)]).toEqual(['054c:0ce6', '045e:028e']);
  });
  it('finds nothing in an empty file or a slot with no ids', () => {
    expect(parseSteamPads('').size).toBe(0);
    expect(parseSteamPads('[slot 0]\nname=Odd\n').size).toBe(0);
  });
});

describe('withoutWrappedPads', () => {
  const wrapped = new Set(['054c:0ce6']);
  it('drops the raw node of a wrapped pad and keeps Steam\'s', () => {
    expect(withoutWrappedPads([steam, dualsense], wrapped)).toEqual([steam]);
  });
  it('keeps a pad Steam does not wrap', () => {
    expect(withoutWrappedPads([steam, dualsense, generic], wrapped)).toEqual([steam, generic]);
  });
  it('keeps a node whose ids could not be read', () => {
    const unknown = { name: 'x', vendor: null, product: null };
    expect(withoutWrappedPads([steam, unknown], wrapped)).toEqual([steam, unknown]);
  });
  it('drops nothing while no Steam virtual pad exists, so a stale file cannot leave a pad with no node', () => {
    expect(withoutWrappedPads([dualsense], wrapped)).toEqual([dualsense]);
  });
  it('drops nothing with an empty file', () => {
    expect(withoutWrappedPads([steam, dualsense], new Set())).toEqual([steam, dualsense]);
  });
});
