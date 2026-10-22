import { describe, it, expect, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcMain } from 'electron';
import type { DeveloperStatus, PlatformInfo } from '../../shared/types';
import { createKeyStore, existingKeyLines, parsePublicKey } from './keys';
import { registerDeveloperIpc } from './ipc';
import { createDeveloperService } from './service';
import { createDeveloperStore } from './store';
import type { PairingClosedReason } from './pairing-server';
import type { SshServer } from './ssh-server';

const str = (b: Buffer): Buffer => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
const keyLine = (comment: string): string => {
  const raw = Buffer.from(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string, 'base64url');
  return `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(raw)]).toString('base64')} ${comment}`;
};
const linux: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } };

function setup(over: { address?: string | null; os?: PlatformInfo['os']; unsafe?: string[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'loadkit-svc-keys-'));
  const home = join(root, 'home');
  mkdirSync(join(home, '.ssh'), { recursive: true });
  const fs = { readFileSync, writeFileSync, mkdirSync, chmodSync, renameSync, rmSync, statSync };
  const keys = createKeyStore(join(root, 'developer', 'ssh', 'authorized_keys'), fs);
  if (over.unsafe) keys.unsafeDirs = () => over.unsafe!;
  let on = false;
  const ssh = {
    unavailableReason: () => null, state: () => ({ on, user: 'deck', port: 2222 as const }),
    onChanged: () => () => undefined,
    start: vi.fn(), extend: vi.fn(), adoptOrCleanup: vi.fn(),
    stop: vi.fn(async () => { on = false; }),
  } as unknown as SshServer & { stop: ReturnType<typeof vi.fn> };
  const hooks: { onKey?: (k: never, l: string) => void; onClosed?: (r: PairingClosedReason) => void } = {};
  const pairingServer = { open: vi.fn(() => ({ url: 'http://192.168.1.9:2223/', code: '654321' })), close: vi.fn(), isOpen: () => true };
  const store = createDeveloperStore(root);
  const platform = over.os ? { ...linux, os: over.os } : linux;
  const service = createDeveloperService({
    platform, store, ssh, user: 'deck', now: () => 5000, keys,
    existingKeys: () => existingKeyLines(home, fs),
    createPairing: h => { Object.assign(hooks, h); return pairingServer; },
    address: () => (over.address === undefined ? '192.168.1.9' : over.address),
  });
  const handlers = new Map<string, (...a: never[]) => unknown>();
  registerDeveloperIpc({ handle: (c, h) => { handlers.set(c, h as never); } } as Pick<IpcMain, 'handle'>, { service, platform });
  const call = (c: string, ...a: unknown[]) => (handlers.get(c) as (...x: unknown[]) => unknown)({}, ...a);
  return { service, keys, ssh, hooks, pairingServer, store, home, call, setOn: (v: boolean) => { on = v; }, root };
}
const send = (h: ReturnType<typeof setup>, line: string) => { const p = parsePublicKey(line); if (!p.ok) throw new Error(p.reason); h.hooks.onKey!(p.key as never, p.line); return p; };

describe('developer keys service', () => {
  it('startPairing opens the page and publishes url + code; no home network refuses without listening', async () => {
    const h = setup();
    expect(await h.service.startPairing()).toEqual({ ok: true });
    expect((h.service.getStatus() as DeveloperStatus)).toMatchObject({ pairing: { url: 'http://192.168.1.9:2223/', code: '654321' } });
    const none = setup({ address: null });
    expect(await none.service.startPairing()).toEqual({ ok: false, error: 'Not on a home network' });
    expect(none.pairingServer.open).not.toHaveBeenCalled();
  });
  it('a key from the pairing page is pending only: not in the store until confirmPairedKey(true)', async () => {
    const h = setup();
    await h.service.startPairing();
    const p = send(h, keyLine('laptop'));
    h.hooks.onClosed!('confirmed');
    expect(h.keys.list()).toEqual([]);
    expect((h.service.getStatus() as DeveloperStatus)).toMatchObject({ keys: [], pairing: { pendingKey: { fingerprint: p.key.fingerprint } } });
    expect(await h.service.confirmPairedKey(true)).toEqual({ ok: true });
    expect(h.keys.list().map(k => k.fingerprint)).toEqual([p.key.fingerprint]);
    expect((h.service.getStatus() as DeveloperStatus).pairing).toBeUndefined();
    expect(h.store.read().history[0]).toMatchObject({ event: 'key-added', detail: p.key.fingerprint });
  });
  it('confirmPairedKey(false) discards, and with nothing pending it refuses', async () => {
    const h = setup();
    expect(await h.service.confirmPairedKey(true)).toMatchObject({ ok: false });
    await h.service.startPairing();
    send(h, keyLine('x'));
    expect(await h.service.confirmPairedKey(false)).toEqual({ ok: true });
    expect(h.keys.list()).toEqual([]);
    expect((h.service.getStatus() as DeveloperStatus).pairing).toBeUndefined();
    expect(await h.service.confirmPairedKey(true)).toMatchObject({ ok: false });
  });
  it('only one pending key: a second one is ignored, and a new pairing is refused while one waits', async () => {
    const h = setup();
    await h.service.startPairing();
    const first = send(h, keyLine('first'));
    send(h, keyLine('second'));
    expect((h.service.getStatus() as DeveloperStatus).pairing?.pendingKey?.fingerprint).toBe(first.key.fingerprint);
    expect(await h.service.startPairing()).toMatchObject({ ok: false });
    await h.service.confirmPairedKey(true);
    expect(h.keys.list()).toHaveLength(1);
  });
  it('stopPairing closes the listener and discards a pending key', async () => {
    const h = setup();
    await h.service.startPairing();
    send(h, keyLine('x'));
    h.service.stopPairing();
    expect(h.pairingServer.close).toHaveBeenCalled();
    expect((h.service.getStatus() as DeveloperStatus).pairing).toBeUndefined();
    expect(await h.service.confirmPairedKey(true)).toMatchObject({ ok: false });
    expect(h.keys.list()).toEqual([]);
  });
  it('hiding the section closes the pairing page; a dead page (wrong codes / timeout) clears the code', async () => {
    const h = setup();
    await h.service.startPairing();
    h.hooks.onClosed!('wrong-codes');
    expect((h.service.getStatus() as DeveloperStatus).pairing).toBeUndefined();
    await h.service.startPairing();
    h.service.hide();
    expect(h.pairingServer.close).toHaveBeenCalled();
    expect((h.service.getStatus() as DeveloperStatus).pairing).toBeUndefined();
  });
  it('removing the last key while access is on turns access off; removing one of two does not', async () => {
    const h = setup();
    const a = h.keys.add(keyLine('a'));
    const b = h.keys.add(keyLine('b'));
    h.setOn(true);
    expect(await h.service.removeKey(a.fingerprint)).toEqual({ ok: true });
    expect(h.ssh.stop).not.toHaveBeenCalled();
    expect(await h.service.removeKey(b.fingerprint)).toEqual({ ok: true });
    expect(h.ssh.stop).toHaveBeenCalledWith('off');
    expect(h.store.read().history.map(e => e.event)).toContain('key-removed');
  });
  it('removeKey rejects malformed or unknown fingerprints', async () => {
    const h = setup();
    h.keys.add(keyLine('a'));
    expect(await h.service.removeKey('../../etc')).toMatchObject({ ok: false });
    expect(await h.service.removeKey('SHA256:' + 'A'.repeat(43))).toMatchObject({ ok: false });
    expect(h.keys.list()).toHaveLength(1);
  });
  it('existing keys: lists valid ones not already added, skips option-prefixed, and adds by fingerprint', async () => {
    const h = setup();
    const good = keyLine('already-on-machine');
    const optioned = keyLine('optioned');
    writeFileSync(join(h.home, '.ssh', 'authorized_keys'), `${good}\ncommand="x" ${optioned}\n`);
    const listed = h.service.listExistingKeys();
    expect(listed.map(k => k.comment)).toEqual(['already-on-machine']);
    expect(await h.service.addExistingKey(listed[0]!.fingerprint)).toEqual({ ok: true });
    expect(h.keys.list().map(k => k.comment)).toEqual(['already-on-machine']);
    expect(h.service.listExistingKeys()).toEqual([]);
    expect(await h.service.addExistingKey(listed[0]!.fingerprint)).toEqual({ ok: true }); // idempotent
    expect(h.keys.list()).toHaveLength(1);
    const p = parsePublicKey(optioned);
    if (p.ok) expect(await h.service.addExistingKey(p.key.fingerprint)).toMatchObject({ ok: false });
  });
  it('status carries the StrictModes folder problems with a fix command', () => {
    const h = setup({ unsafe: ['/home/deck/.config'] });
    expect((h.service.getStatus() as DeveloperStatus).keyFolderProblems).toEqual([{ dir: '/home/deck/.config', command: 'chmod go-w /home/deck/.config' }]);
    expect((setup().service.getStatus() as DeveloperStatus).keyFolderProblems).toBeUndefined();
  });
  it('non-Linux: every key channel is inert', async () => {
    const h = setup({ os: 'macos' });
    expect(await h.call('loadkit:developer:startPairing')).toMatchObject({ ok: false });
    expect(await h.call('loadkit:developer:confirmPairedKey', true)).toMatchObject({ ok: false });
    expect(await h.call('loadkit:developer:removeKey', 'x')).toMatchObject({ ok: false });
    expect(await h.call('loadkit:developer:addExistingKey', 'x')).toMatchObject({ ok: false });
    expect(await h.call('loadkit:developer:listExistingKeys')).toEqual([]);
    expect(h.pairingServer.open).not.toHaveBeenCalled();
  });
  it('ipc validates argument types', async () => {
    const h = setup();
    expect(await h.call('loadkit:developer:confirmPairedKey', 'yes')).toMatchObject({ ok: false });
    expect(await h.call('loadkit:developer:removeKey', { fp: 1 })).toMatchObject({ ok: false });
    expect(await h.call('loadkit:developer:addExistingKey', 42)).toMatchObject({ ok: false });
  });
});
