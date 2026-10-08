// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { createRendererBoundary, rendererDocument, rendererPreferences } from './renderer-boundary';
import { browserLink, isTrustedDocument, preloadDocument, TRUSTED_DOCUMENT_ARGUMENT } from '../shared/renderer-trust';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const document = 'file:///Application%20Support/Loadkit/renderer/index.html';
// Electron event overloads are intentionally represented by one dynamic mock dispatcher.
/* eslint-disable @typescript-eslint/no-explicit-any */
function fixture() {
  const handlers = new Map<string, (...args: any[]) => any>();
  const events = new Map<string, (...args: any[]) => void>();
  let close = () => {};
  const web = { isDestroyed: vi.fn(() => false), getURL: vi.fn(() => document), mainFrame: { url: document },
    on: vi.fn((name, listener) => { events.set(name, listener); }), setWindowOpenHandler: vi.fn() };
  const boundary = createRendererBoundary({ handle: (channel, handler) => { handlers.set(channel, handler); } }, document);
  boundary.register({ webContents: web, once: (_event: string, listener: () => void) => { close = listener; } } as unknown as BrowserWindow);
  const event = { sender: web, senderFrame: web.mainFrame } as unknown as IpcMainInvokeEvent;
  return { boundary, web, event, handlers, events, close: () => close() };
}

describe('renderer authority boundary', () => {
  it('trusts the exact file or development document and its hash, never sibling documents or queries', () => {
    for (const expected of [document, 'http://localhost:5173/']) {
      expect(isTrustedDocument(expected, expected)).toBe(true);
      expect(isTrustedDocument(expected + '#/games', expected)).toBe(true);
      for (const raw of [expected + '?evil=1', expected + '/evil', 'about:blank', 'data:text/html,test', 'https://localhost:5173/', 'http://localhost:51730/']) {
        expect(isTrustedDocument(raw, expected)).toBe(false);
      }
    }
    expect(rendererDocument(true, '/app/index.html', 'http://localhost:5173/')).toBe('file:///app/index.html');
    expect(rendererDocument(false, '/app/index.html', 'http://localhost:5173')).toBe('http://localhost:5173/');
    expect(() => rendererDocument(false, '/app/index.html', 'file:///evil')).toThrow();
    expect(preloadDocument([TRUSTED_DOCUMENT_ARGUMENT + encodeURIComponent(document)])).toBe(document);
    expect(preloadDocument([TRUSTED_DOCUMENT_ARGUMENT + '%invalid'])).toBe('');
    expect(preloadDocument([TRUSTED_DOCUMENT_ARGUMENT + 'a', TRUSTED_DOCUMENT_ARGUMENT + 'b'])).toBe('');
    expect(rendererPreferences('/preload.cjs', document)).toMatchObject({ sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, webviewTag: false });
  });
  it('rejects every unregistered, destroyed, child, missing, detached or foreign IPC sender before invoking effects', () => {
    const f = fixture(); const effect = vi.fn(() => 'trusted');
    f.boundary.ipc.handle('dangerous', effect);
    const call = f.handlers.get('dangerous')!;
    expect(call(f.event)).toBe('trusted');
    effect.mockClear();
    expect(() => call({ ...f.event, senderFrame: null })).toThrow('Untrusted');
    expect(() => call({ ...f.event, senderFrame: { url: document } })).toThrow('Untrusted');
    expect(() => call({ ...f.event, sender: { ...f.web } })).toThrow('Untrusted');
    f.web.mainFrame.url = 'https://foreign.invalid/';
    expect(() => call(f.event)).toThrow('Untrusted');
    f.web.mainFrame.url = document;
    f.web.getURL.mockReturnValue('https://foreign.invalid/');
    expect(() => call(f.event)).toThrow('Untrusted');
    f.web.getURL.mockReturnValue(document);
    f.web.isDestroyed.mockReturnValue(true);
    expect(() => call(f.event)).toThrow('Untrusted');
    f.web.isDestroyed.mockReturnValue(false);
    f.close();
    expect(() => call(f.event)).toThrow('Untrusted');
    expect(effect).not.toHaveBeenCalled();
  });
  it('denies foreign navigation, redirects, child frames, webviews and popups without opening the browser', () => {
    const f = fixture(); const preventDefault = vi.fn();
    const open = vi.fn(async () => {}); f.boundary.registerBrowserLinks(open);
    f.events.get('will-navigate')!({ preventDefault }, 'https://example.org/');
    f.events.get('will-redirect')!({ preventDefault }, document, false, false);
    f.events.get('will-frame-navigate')!({ preventDefault, url: document, isMainFrame: false });
    f.events.get('will-attach-webview')!({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(4);
    f.events.get('will-navigate')!({ preventDefault }, document + '#route');
    expect(preventDefault).toHaveBeenCalledTimes(4);
    expect(f.web.setWindowOpenHandler.mock.calls[0][0]({ url: 'https://example.org' })).toEqual({ action: 'deny' });
    expect(open).not.toHaveBeenCalled();
  });
  it('opens only validated HTTPS links from the trusted document', async () => {
    const f = fixture(); const open = vi.fn(async () => {}); f.boundary.registerBrowserLinks(open);
    const call = f.handlers.get('loadkit:openBrowserLink')!;
    for (const raw of ['http://example.org', 'file:///app', 'javascript:alert(1)', 'steam://run/1', 'https://user:pass@example.org/', 'https://example.org/\n', 'https:\\example.org', null]) {
      expect(browserLink(raw)).toBeNull();
      expect(() => call(f.event, raw)).toThrow('Unsupported');
    }
    await call(f.event, 'https://example.org/source');
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('https://example.org/source');
    f.web.mainFrame.url = 'https://foreign.invalid/';
    expect(() => call(f.event, 'https://example.org')).toThrow('Untrusted');
    expect(open).toHaveBeenCalledTimes(1);
  });
  it('routes every runtime Electron IPC registration through the guarded adapter', () => {
    const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(source).toContain('ipcMain as electronIpcMain');
    expect(source).toContain('const ipcMain = rendererBoundary.ipc;');
    expect(source.match(/electronIpcMain/g)).toHaveLength(2);
    const scan = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = join(dir, entry.name);
        if (entry.isDirectory()) scan(file);
        else if (file.endsWith('.ts') && !file.endsWith('.test.ts') && file !== new URL('./index.ts', import.meta.url).pathname) {
          expect(readFileSync(file, 'utf8')).not.toMatch(/import\s*\{[^}]*\bipcMain\b[^}]*\}\s*from\s*['"]electron/);
        }
      }
    };
    scan(new URL('.', import.meta.url).pathname);
  });
});
