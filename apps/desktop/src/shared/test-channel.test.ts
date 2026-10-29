// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { testChannelRuntimeDir, testChannelSocketPath } from './test-channel';

describe('where the test channel socket lives', () => {
  it('is in XDG_RUNTIME_DIR when it is set', () => {
    expect(testChannelSocketPath(testChannelRuntimeDir({ XDG_RUNTIME_DIR: '/run/user/1000' }, 1000))).toBe('/run/user/1000/loadkit-test-channel.sock');
  });

  it('falls back to /run/user/<uid>, as the device helper does, when XDG_RUNTIME_DIR is unset or empty (never /tmp)', () => {
    expect(testChannelRuntimeDir({}, 1000)).toBe('/run/user/1000');
    expect(testChannelRuntimeDir({ XDG_RUNTIME_DIR: '' }, 1000)).toBe('/run/user/1000');
    expect(testChannelSocketPath(testChannelRuntimeDir({}, 1234))).toBe('/run/user/1234/loadkit-test-channel.sock');
  });
});
