import { app, BrowserWindow, Menu, ipcMain, nativeImage, safeStorage } from 'electron';
import { join } from 'node:path';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  appendFileSync,
  chmodSync,
  statSync,
} from 'node:fs';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { getPlatformInfo, detectDeviceClass, readDmiProductName } from './platform';
import { resolveWindowMode } from './window';
import { loadCatalog } from './catalog';
import { getSteamRoot, listSteamUsers } from './steam/paths';
import { createSteamService } from './steam/index';
import { detectChromeFlatpak, installChromeFlatpak } from './steam/browser';
import { launchExternal } from './steam/launch';
import { scanInstalledGames } from './steam/library-scan';
import { loadGames } from './games';
import { joinLibrary } from './library-join';
import { createInstaller } from './installer/index';
import { createAuthService } from './auth';
import { createLibraryService } from './library';
import { createTokenStore, createJsonFileStore } from './token-store';
import { createEvdevGamepadReader } from './gamepad/index';
import { readLibraryCache } from './steam/librarycache';
import { resolveArtForEntry } from './art/resolve';
import { walk } from './art/walk';
import { registerArtProtocol, registerArtProtocolScheme } from './art/protocol';
import type { InstallProgress, LibraryData, LibraryGame } from '../shared/types';
import type { QueuedWrite } from './library';

const REMOTE_URL_RE = /^https?:\/\//i;

// Renderer-asset art paths (relative, e.g. "covers/netflix-hero.png") live next to the
// packaged app's resources; in dev they live in src. Mirrors seedPath() in catalog.ts.
function rendererAssetPath(relPath: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, relPath)
    : join(__dirname, '../../src/renderer', relPath);
}

async function fetchBuf(url: string): Promise<Buffer> {
  if (REMOTE_URL_RE.test(url)) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`fetch ${url} failed: ${res.status} ${res.statusText}`);
    return Buffer.from(await res.arrayBuffer());
  }
  return readFileSync(rendererAssetPath(url));
}

function buildSteamService() {
  const platform = process.platform;
  const home = os.homedir();
  const root = getSteamRoot(platform, process.env, home, existsSync);
  const users = root
    ? listSteamUsers(root, {
        readDirs: (p) => readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name),
        exists: existsSync,
      })
    : [];
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args);
  return createSteamService({
    platform, loadkitExe: app.getPath('exe'), root, users,
    chromePresent: platform === 'linux' ? detectChromeFlatpak(run) : false,
    readFile: (p) => (existsSync(p) ? readFileSync(p) : null),
    writeFile: (p, b) => writeFileSync(p, b),
    ensureDir: (p) => mkdirSync(p, { recursive: true }),
    fetchBuf,
    toJpeg: (b) => nativeImage.createFromBuffer(b).toJPEG(90),
    toPng: (b) => nativeImage.createFromBuffer(b).toPNG(),
    writeImage: (p, b) => writeFileSync(p, b),
    imageExists: existsSync,
    removeImage: (p) => { if (existsSync(p)) rmSync(p); },
  });
}

function buildInstaller(emit: (p: InstallProgress) => void) {
  return createInstaller({
    platform: process.platform,
    home: os.homedir(),
    run: (c, a) => spawnSync(c, a),
    spawnStream: (c, a) => {
      const child = spawn(c, a);
      return {
        onStdout: (cb) => {
          child.stdout?.on('data', (d) => cb(String(d)));
          child.stderr?.on('data', (d) => cb(String(d)));
        },
        onClose: (cb) => {
          child.on('close', (code) => cb(code));
          child.on('error', (err) => { console.error('[loadkit] install spawn error', err); cb(null); });
        },
      };
    },
    spawn: (c, a, o) => spawn(c, a, o),
    appImage: {
      fetch: async (url) => {
        const res = await fetch(url, { signal: AbortSignal.timeout(600000) });
        return {
          ok: res.ok,
          status: res.status,
          contentLength: Number(res.headers.get('content-length')) || null,
          // Node's web-streams `ReadableStream` genuinely implements `Symbol.asyncIterator`
          // at runtime (see @types/node's stream/web.d.ts); TS 5.9's generic Uint8Array
          // (`Uint8Array<ArrayBuffer>` vs `<ArrayBufferLike>`) just makes the two interfaces
          // not *structurally* overlap enough for a direct `as`, hence the `unknown` hop.
          body: res.body as unknown as AsyncIterable<Uint8Array>,
          url: res.url,
        };
      },
      ensureDir: (d) => mkdirSync(d, { recursive: true }),
      writeChunk: (p, chunk) => appendFileSync(p, Buffer.from(chunk)),
      chmod: (p, mode) => chmodSync(p, mode),
      remove: (p) => { if (existsSync(p)) rmSync(p); },
      exists: existsSync,
      createHash: () => {
        const h = createHash('sha256');
        return { update: (c: Uint8Array) => { h.update(Buffer.from(c)); }, digest: () => h.digest('hex') };
      },
    },
    emit,
  });
}

function buildAuthAndLibrary() {
  const dir = join(app.getPath('userData'), 'loadkit');
  mkdirSync(dir, { recursive: true });
  const fs = { readFileSync, writeFileSync, existsSync, rmSync };
  const tokenStore = createTokenStore({ path: join(dir, 'session.bin'), safeStorage, fs });
  const cacheStore = createJsonFileStore<LibraryData>({ path: join(dir, 'library-cache.json'), fs });
  const queueStore = createJsonFileStore<QueuedWrite[]>({ path: join(dir, 'library-queue.json'), fs });
  const auth = createAuthService({
    readToken: tokenStore.readToken, writeToken: tokenStore.writeToken, clearToken: tokenStore.clearToken,
  });
  const library = createLibraryService({
    getToken: tokenStore.readToken,
    readCache: cacheStore.read, writeCache: cacheStore.write,
    readQueue: () => queueStore.read() ?? [], writeQueue: queueStore.write,
  });
  return { auth, library };
}

// The webContents intents from the evdev gamepad reader (see gamepad/index.ts) are forwarded
// to — scoped like loadkit:installProgress's e.sender.send, not a broadcast to every window.
// Loadkit only ever has the one window open (see the win.focus() comment below), so "the most
// recently created window" is always the right target.
let activeWebContents: Electron.WebContents | null = null;

function createWindow(): void {
  // Fullscreen by default (see resolveWindowMode in ./window.ts): Loadkit is a couch/TV/handheld
  // launcher, so fullscreen, native-resolution rendering is the intended presentation everywhere.
  //
  // Found 2026-07-29 on a real 4K TV via a Valve Steam Machine in Steam Game Mode: the window was
  // hardcoded to 1280x800 (16:10). That happens to be an EXACT match for a Steam Deck's panel size,
  // so on a Deck it coincidentally filled the screen and this went unnoticed for a long time. On the
  // TV (3840x2160, 16:9) gamescope instead scaled that 1280x800 window up ~2.7x to fill the display,
  // producing black pillarbox bars down both sides and visibly soft/blurry text. Going fullscreen
  // lets the renderer draw at the display's native resolution instead of being upscaled.
  //
  // Set LOADKIT_WINDOWED to opt back into a normal 1280x800 window for local dev on a Mac, where
  // forcing fullscreen would be disruptive.
  const mode = resolveWindowMode(process.env);
  const win = new BrowserWindow({
    show: false,
    ...mode,
    webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: false },
  });
  const wc = win.webContents;
  activeWebContents = wc;
  win.on('closed', () => { if (activeWebContents === wc) activeWebContents = null; });
  win.on('ready-to-show', () => {
    win.show();
    // Measured 2026-07-30 via CDP on a real Valve Steam Machine (Steam Game Mode/gamescope,
    // fullscreen): `navigator.getGamepads()` returned four permanent nulls (`nonNull: 0`) while
    // the SAME process held /dev/input/event257 ("Microsoft X-Box 360 pad 2") open and that
    // device emitted 1.1MB of real input in 45s of button presses — i.e. a live pad the OS was
    // feeding, invisible to the page. The one standout field: `docFocused: false`. Chromium only
    // exposes gamepads to a FOCUSED document (deliberate, documented behaviour) — a visible-but-
    // unfocused window gets nulls forever no matter how many pads exist, and `show()` alone does
    // not imply focus, especially under a compositor (gamescope) that may not honour a bare
    // show/map request as a focus grant. So: explicitly ask for it. `win.focus()` asks the OS/
    // compositor to give the native window input focus; `win.webContents.focus()` additionally
    // focuses the renderer side, which is the actual thing Chromium's gamepad-visibility check
    // reads. Deliberately NOT using `alwaysOnTop`: Loadkit hands off to full games, and a
    // permanently-on-top launcher window would misbehave badly for every one of them. Also
    // deliberately NOT calling `win.moveTop()`: that only reorders THIS app's own windows relative
    // to each other (Electron z-order within the app, not a global OS raise), and Loadkit only
    // ever has the one window open — there is nothing else in its own stack to be above, so it
    // would be a no-op here. Re-run on every `ready-to-show` (not just once at startup) since
    // `app.on('activate')` can recreate the window later. Regaining focus after the Steam overlay
    // or an alt-tab is handled by Chromium itself once the OS hands focus back — nothing here
    // suppresses that, so no extra `focus`/`blur` wiring is needed for the recovery case.
    win.focus();
    win.webContents.focus();
  });
  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']);
    // Dev-only: the application menu (and its default "Toggle Developer Tools" accelerator) is
    // removed entirely below, so open devtools automatically here instead — this keeps devtools
    // reachable in development without reintroducing a menu bar in production.
    win.webContents.openDevTools();
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function artCacheDir(): string {
  return join(app.getPath('userData'), 'loadkit', 'art-cache');
}

/** Enrich each installed game's art with its local Steam library-cache art (see the precedence
 *  comment in art/resolve.ts). Only GameEntry carries a steamAppId — AppEntry (web shortcuts
 *  like Netflix) never does, so this is correctly a no-op for them; it never touches the
 *  separate getCatalog/AppEntry path at all. A missing Steam install, or an installed game with
 *  no catalog row or no steamAppId, is left exactly as joinLibrary produced it. */
async function enrichLibraryArt(library: LibraryGame[], steamRoot: string | null): Promise<LibraryGame[]> {
  if (!steamRoot) return library;
  const cacheDir = join(steamRoot, 'appcache', 'librarycache');
  const cacheDeps = { walk, mtime: (p: string) => statSync(p).mtimeMs };
  // The community art source stays OFF until SteamGridDB's API terms have been read (see
  // art/resolve.ts) — this is never actually called today. It throws rather than being
  // omitted because ArtContext requires it, and resolveArtForEntry already treats a failed
  // fetch as "this kind can't be resolved," never fatal.
  const fetchToCache = async (): Promise<string> => {
    throw new Error('community art source is not wired up yet');
  };
  return Promise.all(
    library.map(async (entry) => {
      const appId = entry.game?.steamAppId;
      if (!entry.game || !appId) return entry;
      // Per-entry isolation, not a try/catch around the whole Promise.all: Steam actively
      // writes and replaces this exact directory while its client (and this app) may be
      // running, so a file walk() just listed can vanish before readLibraryCache's later
      // statSync reads its mtime — a real race, not a hypothetical. Left uncaught, that throw
      // would reject this ONE array entry's promise, which Promise.all turns into a total
      // failure for EVERY game, not just the one that raced. art/resolve.ts already states the
      // house rule for this feature ("A failed art fetch is never fatal — the tile falls back
      // to initials") — this is the same rule applied to the Steam-cache branch, which unlike
      // the community-fetch branch had nothing catching its throw.
      try {
        const cache = readLibraryCache(cacheDir, appId, cacheDeps);
        const art = await resolveArtForEntry(entry.game.art, {
          steamAppId: appId,
          cache,
          fetchToCache,
          communityEnabled: false,
        });
        return { ...entry, game: { ...entry.game, art } };
      } catch (err) {
        console.warn(`[loadkit] steam-cache art lookup failed for "${entry.game.name}" (${appId})`, err);
        return entry;
      }
    }),
  );
}

// Must run before the app's `ready` event fires — Electron only accepts privileged-scheme
// registration up to that point (see art/protocol.ts). This is a synchronous, side-effecting
// module-load-time call, not something to unit test directly.
registerArtProtocolScheme();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.whenReady().then(() => {
    // Console-OS UI driven by a gamepad on a TV: the stock "File / Edit / View / Window / Help"
    // menu bar has no pointer to drive it and breaks the full-bleed presentation. Remove it
    // entirely (not just autoHideMenuBar, which still renders it on some platforms/inputs).
    // The app's own UI provides navigation and Escape/Back is already handled in the renderer.
    Menu.setApplicationMenu(null);
    // Allowed roots for the loadkit-art:// handler: Steam's own library-cache art (only if a
    // Steam install was actually found on this machine) and our own art-cache directory (not
    // written to by anything yet — the community source is off — but allowlisted now so
    // turning it on later is additive, not another wiring task). Registered once, before the
    // window loads, per art/protocol.ts's own contract (must run after app-ready).
    const steamRootForArt = getSteamRoot(process.platform, process.env, os.homedir(), existsSync);
    registerArtProtocol([
      ...(steamRootForArt ? [join(steamRootForArt, 'appcache', 'librarycache')] : []),
      artCacheDir(),
    ]);
    ipcMain.handle('loadkit:getPlatformInfo', () => getPlatformInfo());
    ipcMain.handle('loadkit:getCatalog', () => loadCatalog());
    ipcMain.handle('loadkit:getSteamStatus', () => buildSteamService().getStatus());
    ipcMain.handle('loadkit:getGameLibrary', async () => {
      const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync);
      const installed = root
        ? scanInstalledGames(root, {
            readFile: (p) => readFileSync(p, 'utf-8'),
            readDir: (p) => readdirSync(p),
            exists: existsSync,
          })
        : [];
      const games = await loadGames();
      const deviceClass = detectDeviceClass(process.platform, process.env, os.cpus(), readDmiProductName());
      const library = joinLibrary(installed, games, deviceClass);
      return enrichLibraryArt(library, root);
    });
    ipcMain.handle('loadkit:isAddedToSteam', (_e, entry) => buildSteamService().isAdded(entry));
    ipcMain.handle('loadkit:addToSteam', (_e, entry) => buildSteamService().addToSteam(entry));
    ipcMain.handle('loadkit:removeFromSteam', (_e, entry) => buildSteamService().removeFromSteam(entry));
    ipcMain.handle('loadkit:launchExternal', (_e, entry) => launchExternal(entry, process.platform, spawn));
    ipcMain.handle('loadkit:installChrome', () => installChromeFlatpak((c, a) => spawnSync(c, a)));
    ipcMain.handle('loadkit:isInstalled', (_e, entry) => buildInstaller(() => {}).isInstalled(entry));
    ipcMain.handle('loadkit:installApp', (e, entry) =>
      buildInstaller((p) => e.sender.send('loadkit:installProgress', p)).install(entry)
    );
    ipcMain.handle('loadkit:uninstallApp', (_e, entry) => buildInstaller(() => {}).uninstall(entry).then(() => undefined));
    ipcMain.handle('loadkit:launchApp', (_e, entry) => { buildInstaller(() => {}).launch(entry); });
    const { auth, library } = buildAuthAndLibrary();
    ipcMain.handle('loadkit:signIn', (_e, email: string, password: string) => auth.signIn(email, password));
    ipcMain.handle('loadkit:signUp', (_e, email: string, password: string, name?: string) => auth.signUp(email, password, name));
    ipcMain.handle('loadkit:signOut', () => auth.signOut());
    ipcMain.handle('loadkit:getSession', () => auth.getSession());
    ipcMain.handle('loadkit:getLibrary', () => library.getLibrary());
    ipcMain.handle('loadkit:toggleFavorite', (_e, slug: string, on: boolean) => library.toggleFavorite(slug, on));
    ipcMain.handle('loadkit:recordLaunch', (_e, slug: string) => library.recordLaunch(slug));
    // Best-effort: drain any queued writes from a previous offline session at startup.
    void library.flushQueue();
    createWindow();
    // Main-process evdev gamepad reader: reads /dev/input/eventN directly instead of relying on
    // Chromium's Gamepad API, which measurably binds the wrong device under Steam Input (see
    // the commit message for the two on-hardware measurements). No-ops on non-Linux; on Linux it
    // runs ALONGSIDE the renderer's GamepadPoller (still needed for desktop/non-Steam Linux,
    // macOS, Windows), so useInput.ts dedupes if both ever report the same press.
    const stopGamepadReader = createEvdevGamepadReader((intent) => {
      if (activeWebContents && !activeWebContents.isDestroyed()) {
        activeWebContents.send('loadkit:gamepadIntent', intent);
      }
    });
    app.on('before-quit', stopGamepadReader);
    // Background repair, not a user action: re-push corrected artwork (see ART_VERSION in
    // steam/artwork.ts) for any shortcut already in shortcuts.vdf. loadCatalog() is the same
    // live-then-seed loader the loadkit:getCatalog IPC handler uses, called directly here since
    // this is the main process's own first point of catalog access — nothing to wait on from the
    // renderer. refreshArtwork only reads shortcuts.vdf and never enrolls anything (see its
    // comment in steam/index.ts). Never blocks startup or surfaces to the user: fire-and-forget,
    // warnings logged only. Safe to run on every launch — pushArtwork's ART_VERSION stamp makes
    // an already-current grid dir a no-op.
    void loadCatalog()
      .then((entries) => buildSteamService().refreshArtwork(entries))
      .then((warnings) => {
        if (warnings.length) console.warn('[loadkit] refreshArtwork warnings', warnings);
      })
      .catch((err) => console.error('[loadkit] refreshArtwork failed', err));
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
