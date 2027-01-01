// First on purpose: it takes Steam's input module out of the environment before Electron reads it.
import { childProcessEnv, shouldOpenSteamKeyboard, steamInputModule, STEAM_KEYBOARD_URL } from './steam/steam-input-module';
import { createRendererBoundary, rendererDocument, rendererPreferences } from './renderer-boundary';
import { createFirstShow } from './first-show';
import { createModLifetime } from './mods/lifetime';
import { inspectModInstallation } from './mods/installation';
import { createModService } from './mods/service';
import type { ModRelease } from '../shared/mods';
import { registerModsIpc } from './mods/ipc';
import { attachSecondInstance, createPlayRequestRouter, parseLaunchArgs } from './launch-args';
import { addModTile, removalChanges, removeModTile, tilesPresent, type TileContext } from './mods/steam-tile';
import { prefetchTileArt, readBoundedImage, readTileArt } from './mods/tile-art';
import { createModArt } from './mods/art-cache';
import { discoverModInstallations, validateSteamRoot } from './mods/discovery';
import { displayPlan, inspectModRoute, inspectSteamModRoute, launchQualifiedMod } from './mods/launch';
import { inspectGameActivity } from './mods/activity';
import { stageModArchive } from './mods/import';
import { downloadModArchive } from './mods/download';
import { legacyModOwnership } from './mods/ownership';
import { createModsCatalog, modsTrust, scheduleModsCatalogRefresh } from './mods/catalog';
import { createModsCacheStore } from './mods/catalog-store';
import { configureSteamProton, inspectSteamSetup, restoreNeedsSteamChange, restoreSteamProton, steamClientRunning } from './mods/steam-setup';
import { dismissSteamChangeResult, parseSteamChangesArgv, readSteamChangeResult, type ClosedChangeContext } from './steam/closed-changes';
import { findSteamOnPath, processRunDeps, runSteamChangesCli } from './steam/closed-changes-run';
import { queueSteamChanges, restartBlockedReason, type QueueContext } from './steam/closed-changes-queue';
import { rememberVideoMode, restoreVideoMode } from './mods/goldsrc-video';
import type { ModInstallation } from './mods/installation';
import { chooseProton, SYSTEM_COMPAT_DIRS } from './mods/steam-proton';
import { atomicBytes } from './apply/mod-files';
import { readJournal } from './apply/journal';
import { createQualifiedRecipeService } from './apply/qualified-service';
import { fingerprintExecutable } from './apply/fingerprint';
import { createRecipeFetch } from './apply/recipe-fetch';
import { readArchiveManifestCache, writeArchiveManifestCache } from './apply/archive-manifest-cache';
import { scanBattleNet, battleNetLauncher, openBattleNet, type BattleNetDeps } from './battlenet';
import { createGameMetadata } from './game-metadata';
import { registerGameStorageIpc } from './game-storage/ipc';
import { inspectGameFolder } from './game-storage';
import { openInstallJournal, type InstallJob, type InstallJournal } from './game-install/journal';
import { createManagedGogInstallService, createUnavailableManagedGogInstallService,
  type ManagedGogInstallService } from './game-install/service';
import { createOwnerUpdates } from './game-install/owner-updates';
import { registerManagedGameInstallIpc } from './game-install/ipc';
import { launchManagedGogGame } from './game-install/launch';
import { ensureGogBackend } from './gog/backend-provision';
import { gogBackendArtifact } from './gog/backend-artifact';
import { createGogDownloader } from './gog/downloader';
import { verifyLinuxProtonGogInstall, verifyNativeMacGogInstall } from './gog/verify-install';
import { createRunnerService } from './runtime/service';
import { builtInRunnerRegistry } from './runtime/registry';
import { runnerMetadata } from './runtime/runner-metadata';
import { pickInstallJob } from './launch-profile/find-job';
import { reconcileInstallationRunner, switchInstallationRunner } from './game-install/runner-switch';
import { createLaunchProfileStore } from './launch-profile/store';
import { createLaunchProfileService } from './launch-profile/service';
import { registerLaunchProfileIpc } from './launch-profile/ipc';
import type { RunnerPlatform } from './runtime/manifest';
import { runnerHost } from './game-install/route';
import { migrateLegacyInstallJobs } from './runtime/migration';
import { createManagedAccess, LEGACY_RECIPE_RECOVERY_MESSAGE } from './game-install/access';
import { fetchHttpsOnly } from './fetch-https';
import { createEpicAccountStore, createEpicLocalService, createEpicSyncService } from './epic/account';
import { createEpicProvider } from './epic/provider';
import { createManagedEpicInstallService, createUnavailableManagedEpicInstallService, type ManagedEpicInstallService } from './game-install/epic-service';
import { registerManagedEpicInstallIpc } from './game-install/epic-ipc';
import { launchManagedEpicGame } from './game-install/epic-launch';
import { launchEpicInstalled, managedEpicOwner } from './game-install/epic-launch-dispatch';
import { createEpicLaunchLeases } from './game-install/epic-launch-leases';
import { createLegendaryBackend, LegendaryError, type LegendaryBackend } from './epic/legendary';
import { legendaryBackendArtifact } from './epic/legendary-artifact';
import { ensurePinnedBackend } from './game-install/backend-provision';
import { listProcfsProcesses } from './epic/processes';
import { createEpicCloudClient } from './epic/cloud';
import { openEpicLogin } from './epic/login-window';
import { createAccountSyncService } from './account-sync';
import { app, BrowserWindow, Menu, dialog, ipcMain as electronIpcMain, nativeImage, powerMonitor, powerSaveBlocker, safeStorage, screen, shell } from 'electron';
import { join, dirname, parse, resolve, sep } from 'node:path';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  rmdirSync,
  lstatSync,
  openSync,
  readSync,
  closeSync,
  createReadStream,
  appendFileSync,
  chmodSync,
  renameSync,
  statSync,
  fstatSync,
  realpathSync,
  symlinkSync,
  readlinkSync,
} from 'node:fs';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import electronUpdater from 'electron-updater';
import { initUpdater, isLoadkitSignedMacApp, type UpdaterHandle } from './updater/index';
import { initDiagnostics, updaterLogger, resolveDiagnosticsToken, type Diagnostics } from './diagnostics/index';
import { getPlatformInfo, detectDeviceClass, detectPlatform, readDmiProductName } from './platform';
import { hiddenStart, resolveWindowMode } from './window';
import { readPresentationOverride, writePresentationOverride } from './presentation-store';
import { loadGuides } from './guides';
import { readWindowSize, writeWindowSize } from './window-size-store';
import { buildAppMenuTemplate } from './app-menu';
import { loadCatalog } from './catalog';
import { getSteamRoot, listSteamUsers } from './steam/paths';
import { createSteamService } from './steam/index';
import {
  steamForceInputPlan, forceSteamInput, writeSteamPipe, createSteamInputArbiter, scanOtherSteamGame, releaseSteamInputBeforeExit,
  STEAM_FORCE_INPUT_RELEASE_URL,
  STEAM_KEYBOARD_CLOSE_URL,
  type ForceSteamInputResult, type SteamForceInputPlan,
} from './steam/force-input';
import { scheduleSteamRelaunch } from './steam/relaunch';
import { armSteamInputReleaseWatcher } from './steam/input-release-watcher';
import { armExitWatchdog } from './exit-watchdog';
import { spawnExitKiller } from './exit-killer';
import { findSelfShortcuts, resolveOwnExe } from './steam/self';
import { adoptRelaunchEnv, relaunchTarget, selfAppIdFrom, type RelaunchTarget } from './steam/relaunch-target';
import { isValid as isValidShortcuts, parse as parseShortcuts } from './steam/vdf';
import { detectChromeFlatpak, installChromeFlatpak } from './steam/browser';
import { launchExternal } from './steam/launch';
import { scanInstalledGames } from './steam/library-scan';
import { scanEpicGames } from './epic/library-scan';
import { launchGame, launchManualGame } from './launch/game-launch';
import { readManualGames, addManualGame as persistManualGame, removeManualGame as removeManualGameRecord } from './manual-games-store';
import { buildManualGame, manualGamesToInstalled } from './manual-add';
import { findPushedRuns, groupAlive, RUN_ENV } from './developer/tools/process-group';
import { createPushedGames, PUSHED_APP_ID_PREFIX } from './developer/tools/pushed-games';
import { loadGames as loadLegacyGames, readBundledGameMetadata } from './games';
import { resolveCatalogConfigPath } from './catalog-config';
import { configuredCatalog, attachCatalogStatus, applyBlockedReason, readCatalogConfig } from './signed-catalog';
import { createSignedArtifactDownloader } from './apply/signed-download';
import { listRecipeRecovery } from './apply/recovery-list';
import { joinLibrary, joinModEntries, preferManagedEpic } from './library-join';
import { FLAGS, type FlagName } from '../shared/flags';
import { resolveFlags } from './flags/resolve';
import { flagsPath, loadBetaOptIn, saveBetaOptIn } from './flags/store';
import { registerFlagIpc } from './flags/ipc';
import { registerDeveloperIpc } from './developer/ipc';
import { createDeveloperService } from './developer/service';
import { createDeveloperStore, readDeveloperFileSync } from './developer/store';
import { createDevtoolsRelaunch, diagnosticsDeveloperFields, onBeforeQuit, runDeveloperStartup } from './developer/devtools';
import { createSshServer } from './developer/ssh-server';
import { createLogSink } from './developer/log-sink';
import { createKeyStore, existingKeyLines } from './developer/keys';
import { createPairingServer, randomPairingCode } from './developer/pairing-server';
import { detectFirewall } from './developer/firewall';
import { isPrivateIPv4, privateIPv4 } from './developer/network';
import { applyDevModeFlag, devModeRequested, stripDevModeFlag } from './developer/launch-flag';
import { createDeveloperTools } from './developer/tools/service';
import { createRecentLogs, exportRecentLogs } from './developer/tools/recent-logs';
import { createKeepAwake } from './developer/tools/keep-awake';
import { createAgentServer } from './developer/tools/agent-server';
import { createAgentUi } from './developer/tools/agent-ui';
import { createPushInbox } from './developer/tools/push-inbox';
import { runDoctor as runDeviceDoctor } from './developer/tools/doctor';
import { createRunBuild } from './developer/tools/run-build';
import { createServer as createHttpServer } from 'node:http';
import { gatedHandle } from './flags/ipc';
import { initTelemetry, type TelemetryHandle } from './telemetry/index';
import { buildOutcome } from './telemetry/outcomes';
import { outcomeErrorCode } from '@rig/catalog/content-checks';
import { registerTelemetryIpc } from './telemetry/ipc';
import { buildTipContext } from './submission/context';
import { createTipReporter, SUBMISSION_ENDPOINT } from './submission/reporter';
import { registerSubmissionIpc } from './submission/ipc';
import { createRecipeDrafts } from './recipe-drafts';
import { DRAFT_PREFIX } from '../shared/recipe-trust';
import type { TipContext } from '../shared/submission';
import { createMinecraftService } from './minecraft/index';
import { tileShortcutSpec } from './minecraft/tiles';
import { resolveSource } from './installer/index';
import type { PrismRunner } from './minecraft/paths';
import type { Tile } from '../shared/minecraft';
import { createInstaller } from './installer/index';
import { createAuthService } from './auth';
import { createLibraryService } from './library';
import { createPinnedGamesService, readLocalPins, writeLocalPins } from './pinned-games';
import { createModLibrarySync, type QueuedModWrite } from './mods/library-sync';
import { getLibraryDeviceId, libraryDeviceName, markThisDevice } from './mods/library-device';
import { createBackfillMarker } from './mods/backfill-marker';
import { createTokenStore, createJsonFileStore } from './token-store';
import { createSteamAccountService, type SteamOwnedCache } from './steam-owned-library';
import { createGogAccountService } from './gog/account';
import { createGogCloudClient } from './gog/cloud';
import { createGogSyncService, type GogCloudCache } from './gog/sync';
import { createGogAccountStore } from './gog/account-store';
import { createGogProvider } from './gog/provider';
import { openGogLogin } from './gog/login-window';
import { registerGogIpc } from './gog/ipc';
import { createEvdevGamepadReader } from './gamepad/index';
import { createControllerInput, engineBinary, engineInputWanted } from './gamepad/controller-input';
import { createEngineReader, spawnEngine } from './gamepad/engine-reader';
import { createGamepadIntentForwarder } from './gamepad/intent-forwarder';
import { createTestChannel } from './test-channel/index';
import { flagState } from './test-channel/boot-id';
import { createLaunchLock } from './test-channel/launch-lock';
import {
  gateAddToSteam, gateApplyRecipe, gateBenchmarkStart, gateInstallApp, gateInstallChrome, gateLaunchApp, gateLaunchBattleNet, gateLaunchExternal, gateLaunchGame,
  gateMinecraftLaunch, gateModsExternal, gateModsLaunch, gateOpenPage, gateRemoveApp, gateRemoveFromSteam, gateSteamInstall, gateSteamStartLink,
} from './test-channel/gates';
import { TEST_CHANNEL_FLAG, TEST_CHANNEL_NO_LAUNCH_FLAG, testChannelRuntimeDir, testChannelSocketPath, type RendererTestChannelEvent, type TestChannelEmit } from '../shared/test-channel';
import { watchFocusedApp } from './steam/focused-app-watch';
import { createSteamHandoff, engineHandoffWanted } from './steam/handoff';
import { createGameGate, descendsFrom, parentFromStat, readGamescopeFront, type GateReason } from './gamepad/game-gate';
import { routeEvdevIntents } from './gamepad/evdev-route';
import { walk } from './art/walk';
import { enrichLibraryArt } from './art/enrich-library-art';
import { artUrlFor, registerArtProtocol, registerArtProtocolScheme } from './art/protocol';
import { loadBenchmarkTargets, loadBenchmarkTargetsStatus } from './bench/targets';
import { ensureRunner, fetchRunnerRelease, runnerCachePath, type RunnerDeps } from './bench/runner';
import {
  restoreAfterRun, restoreLeftoverLimiters, runWithTimeout, LIMITER_RESTORE_TIMEOUT_MS,
  type LimiterRestoreDeps, type ChildLike,
} from './bench/limiter-restore';
import { readInstalledBuildId } from './bench/steam-build';
import { checkBenchmarkPermitted } from './bench/license';
import {
  startBenchmark, reattach, isRunInProgress, intentFilePath, lastResultFilePath, toPersistedResult, isPersistableResult,
  type RunDeps, type RunIntent, type RigbenchChild, type PersistedResult,
} from './bench/run';
import { readStatusFile } from './bench/status';
import { buildRunArgv, evidencePaths } from './bench/rigbench-argv';
import { readResultsForGame } from './bench/results';
import { readRecipeIndex, rememberRecipe } from './bench/recipe-index';
import { readGameRecents, recordGamePlayed } from './game-recents';
import {
  buildLadderYaml, findGameResolutionGlobal, resolveRenderResolution,
  type DisplayMode, type SteamSession,
} from './bench/ladder';
import { parseKeyValues } from './steam/keyvalues';
import { createBenchmarkService } from './bench/service';
import { createBenchmarkQuitGuard } from './bench/quit-guard';
import { createRevealSlot } from './bench/reveal';
import { planRecipe, applyRecipe, revertRecipe, recipeApplyStatus, hasJournalRecord, hasRevertRecord, archiveFootprints, type ApplyDeps, type PlanRecipeDeps, type RevertDeps, type StatusDeps } from './apply/index';
import type { InstallProgress, LibraryData, NavIntent, Presentation } from '../shared/types';
import { libraryGameKey, libraryIdentity } from '../shared/types';
import type { ManagedGameInstall } from '../shared/game-install';
import { createGameStatusService, type GameStatusService } from './game-status';
import { createActivityLog } from './activity-log';
import { listJobs } from './jobs';
import { createJobTransitionTracker, benchmarkActivityDetail } from './job-transitions';
import type { QueuedWrite } from './library';
import type { BenchmarkOutcome, BenchmarkTarget, RunnerRelease } from '../shared/bench-types';

const REMOTE_URL_RE = /^https?:\/\//i;

// Renderer-asset art paths (relative, e.g. "covers/netflix-hero.png") live next to the
// packaged app's resources; in dev they live in src. Mirrors seedPath() in catalog.ts.
const loadkitWindows = new Set<number>();
const appDocument = rendererDocument(app.isPackaged, join(__dirname, '../renderer/index.html'), process.env.ELECTRON_RENDERER_URL);
const rendererBoundary = createRendererBoundary(electronIpcMain, appDocument);
const ipcMain = rendererBoundary.ipc;
// A link the renderer opens is a page in the browser: the suite's launch lock holds it back like the rest.
rendererBoundary.registerBrowserLinks(url => (launchBlocked('browser:link') ? Promise.resolve() : shell.openExternal(url)));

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

/** The Steam folder chosen in the mod panel. Throws on a damaged file so the mod panel can ask for it again. */
function selectedSteamRoot(): string | undefined {
  const file = join(app.getPath('userData'), 'loadkit', 'steam-root.json');
  if (!existsSync(file)) return undefined;
  let value: unknown;
  try { value = JSON.parse(readFileSync(file, 'utf8')); } catch { value = undefined; }
  if (!value || typeof value !== 'object' || !('root' in value) || typeof value.root !== 'string')
    throw new Error('The selected Steam folder could not be read. Choose it again.');
  return value.root;
}

/** Library, art and recipe paths: a damaged choice falls back to the default Steam root instead of failing. */
function preferredSteamRoot(): string | undefined {
  try { return selectedSteamRoot(); } catch { return undefined; }
}

/** Where Steam's own files are changed from: the Steam folder Loadkit resolves, Loadkit's data folder and the artwork writers. */
function closedChangeContext(): ClosedChangeContext {
  let steamRoot: string | null = null;
  try { steamRoot = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot()); } catch { /* a damaged folder choice means no Steam change */ }
  return {
    userData: app.getPath('userData'), steamRoot, appImage: process.env.APPIMAGE,
    art: {
      // Steam is down while this runs: artwork comes only from files Loadkit saved earlier (mods/tile-art.ts), never the network.
      fetchBuf: readTileArt(artCacheDir()), toJpeg: (b) => nativeImage.createFromBuffer(b).toJPEG(90), toPng: (b) => nativeImage.createFromBuffer(b).toPNG(),
      write: (p, b) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, b); },
      exists: existsSync, remove: (p) => { if (existsSync(p)) rmSync(p); },
    },
  };
}
/** Loadkit's own Steam tile's app id (never a mod's tile), or null when it has none. Read only for a start from a mod's tile. */
function ownSteamTileId(): string | null {
  const ownExe = resolveOwnExe(process.platform, process.env, app.getPath('exe'));
  const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, preferredSteamRoot());
  if (!ownExe || !root) return null;
  const users = listSteamUsers(root, {
    readDirs: (p) => readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name),
    exists: existsSync,
  });
  const readShortcuts = (p: string) => {
    try { const obj = parseShortcuts(readFileSync(p)); return isValidShortcuts(obj) ? obj : null; } catch { return null; }
  };
  return selfAppIdFrom(findSelfShortcuts(ownExe, users, { readShortcuts, realpath: (p) => realpathSync(p) }).found);
}
/** How this Loadkit starts itself again. Every relaunch (DevTools, "Restart to update", the Steam-changes helper) asks here, so a
 *  Loadkit started from a mod's tile never comes back through that tile (steam/relaunch-target.ts). */
function currentRelaunchTarget(): RelaunchTarget {
  return relaunchTarget({ platform: process.platform, argv: process.argv, env: process.env, selfAppId: ownSteamTileId });
}
function steamQueueContext(allowRestart: boolean): QueueContext {
  const relaunch = currentRelaunchTarget();
  return {
    ...closedChangeContext(), platform: process.platform, appImage: process.env.APPIMAGE, steamAppId: relaunch.steamAppId ?? undefined,
    pid: process.pid, env: relaunch.env, allowRestart,
  };
}
/** The resident process's deps, from the environment the helper unit was started with (its `SteamAppId` was pinned by the helper). */
function steamChangesRunDeps(pid: number) {
  const relaunch = currentRelaunchTarget();
  return processRunDeps({ pid, appImage: process.env.APPIMAGE ?? '', steamBin: findSteamOnPath(process.env) ?? '', steamAppId: relaunch.steamAppId ?? undefined, env: relaunch.env }, (m) => console.warn(m));
}
/** Steam is being restarted to change its settings: leave, so the helper can start. Late enough for the reply to reach the window. */
function quitForSteamChange() { setTimeout(() => app.quit(), 800); }

/** Adding and removing a mod's Steam tile (mods/steam-tile.ts): the Steam folder, Loadkit's stable AppImage and the Steam-closed flow. */
function modTileContext(): TileContext {
  return {
    platform: process.platform, steamRoot: closedChangeContext().steamRoot, appImage: process.env.APPIMAGE,
    queue: async (changes, allowRestart) => {
      const result = await queueSteamChanges(changes, steamQueueContext(allowRestart));
      if (result.ok && result.restarting) quitForSteamChange();
      return result;
    },
    artwork: (release) => prefetchTileArt(release.artwork, {
      cacheDir: artCacheDir(),
      // https only (bounded redirects), and the body is cut off past the size cap as it streams.
      fetchBytes: async (url) => readBoundedImage(await fetchHttpsOnly(url, 15000)),
    }),
  };
}

/** Where a Steam tile's `--play-mod=<id>` goes. Requests wait for the window's renderer to listen, and are delivered once. */
const playRequests = createPlayRequestRouter({
  send: (modId) => mainLoadkitWindow()?.webContents.send('loadkit:mods:play-request', modId),
  focus: () => {
    const win = mainLoadkitWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.focus();
  },
});
/** Loadkit has the one window (see activeWebContents); play requests go to it alone. */
function mainLoadkitWindow(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && loadkitWindows.has(w.webContents.id));
}

function buildSteamService() {
  const platform = process.platform;
  const home = os.homedir();
  const root = getSteamRoot(platform, process.env, home, existsSync, preferredSteamRoot());
  const users = root
    ? listSteamUsers(root, {
        readDirs: (p) => readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name),
        exists: existsSync,
      })
    : [];
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args);
  return createSteamService({
    platform, loadkitExe: app.getPath('exe'), home, root, users,
    chromePresent: platform === 'linux' ? detectChromeFlatpak(run) : false,
    readFile: (p) => (existsSync(p) ? readFileSync(p) : null),
    writeFile: (p, b) => writeFileSync(p, b),
    rename: (from, to) => renameSync(from, to),
    removeFile: (p) => { if (existsSync(p)) rmSync(p); },
    ensureDir: (p) => mkdirSync(p, { recursive: true }),
    fetchBuf,
    toJpeg: (b) => nativeImage.createFromBuffer(b).toJPEG(90),
    toPng: (b) => nativeImage.createFromBuffer(b).toPNG(),
    writeImage: (p, b) => writeFileSync(p, b),
    imageExists: existsSync,
    removeImage: (p) => { if (existsSync(p)) rmSync(p); },
    realpath: (p) => realpathSync(p),
  });
}

function buildInstaller(emit: (p: InstallProgress) => void) {
  return createInstaller({
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
    run: (c, a) => spawnSync(c, a),
    spawnStream: (c, a) => {
      const child = spawn(c, a);
      return {
        onStdout: (cb) => {
          child.stdout?.on('data', (d) => cb(String(d)));
          child.stderr?.on('data', (d) => cb(String(d)));
        },
        // A spawn-level failure (missing binary, EACCES) goes to onError, NOT to onClose with a
        // null code: the runner needs the error itself to say "Flatpak isn't installed on this
        // system" instead of reporting an exit code for a process that never started.
        onError: (cb) => { child.on('error', (err) => { console.error('[loadkit] install spawn error', err); cb(err); }); },
        onClose: (cb) => { child.on('close', (code) => cb(code)); },
      };
    },
    spawn: (c, a, o) => spawn(c, a, { env: childProcessEnv(), ...o }),
    appImage: {
      fetch: async (url) => {
        const res = await fetchHttpsOnly(url, 600000);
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
      rename: (from, to) => renameSync(from, to),
      createHash: () => {
        const h = createHash('sha256');
        return { update: (c: Uint8Array) => { h.update(Buffer.from(c)); }, digest: () => h.digest('hex') };
      },
    },
    emit,
  });
}

// --- Benchmark (Task 7): wires Tasks 3-6 (bench/{targets,runner,preflight,license,run,status})
// plus bench/service.ts's orchestration into window.loadkit.benchmark. Everything Electron/
// fs/process-coupled lives here, exactly like buildSteamService/buildInstaller above; the
// decision logic itself lives in the already-tested bench/*.ts modules and bench/service.ts.

/** When each game was last launched from LoadKit (game-recents.ts). */
function gameRecentsPath(): string {
  return join(app.getPath('userData'), 'loadkit', 'game-recents.json');
}

/** gameSlug -> recipe id, for reading results offline (bench/recipe-index.ts). */
function recipeIndexPath(): string {
  return join(benchRootDir(), 'recipe-index.json');
}

function benchRootDir(): string {
  return join(app.getPath('userData'), 'loadkit', 'bench');
}

function cachedReleasePath(): string {
  return join(benchRootDir(), 'runner-release.json');
}

/** RunnerDeps.readCachedRelease — the offline-availability fallback ensureRunner consults ONLY
 *  when the live runner-release feed fetch fails (see that dep's own doc comment in runner.ts).
 *  A light shape check (not full per-artifact validation) is enough here: ensureRunner already
 *  re-validates every artifact field it actually trusts (sha256 shape, https url) before ever
 *  downloading or executing anything, so this only needs to fail closed to null on a
 *  corrupted/hand-edited file rather than throw. */
function readCachedRelease(): RunnerRelease | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(cachedReleasePath(), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const r = parsed as { version?: unknown; artifacts?: unknown };
    if (typeof r.version !== 'string' || !Array.isArray(r.artifacts)) return null;
    return { version: r.version, artifacts: r.artifacts as RunnerRelease['artifacts'] };
  } catch {
    return null;
  }
}

/** RunnerDeps.writeCachedRelease. Written 0600 under the app-owned userData dir: once wired, a
 *  local process with userData write access could otherwise pair a poisoned release doc with a
 *  matching planted binary and get it executed while offline (see the task brief). Plain
 *  JSON.stringify, per the same round-trip-invariant discipline run.ts's intent file relies on —
 *  no replacer, no whitelist serializer. `mode` on writeFileSync only applies when the file is
 *  CREATED, not when an existing one is overwritten, so the explicit chmodSync afterward is
 *  belt-and-braces to guarantee 0600 either way. */
function writeCachedRelease(release: RunnerRelease): void {
  const p = cachedReleasePath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(release), { mode: 0o600 });
  chmodSync(p, 0o600);
}

function buildRunnerDeps(): RunnerDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    home: app.getPath('userData'),
    fetchRelease: () => fetchRunnerRelease(),
    readCachedRelease,
    writeCachedRelease,
    randomId: () => `${process.pid}-${randomBytes(6).toString('hex')}`,
    fetch: async (url) => {
      const res = await fetchHttpsOnly(url, 600000);
      return {
        ok: res.ok,
        status: res.status,
        contentLength: Number(res.headers.get('content-length')) || null,
        body: res.body as unknown as AsyncIterable<Uint8Array>,
        url: res.url,
      };
    },
    ensureDir: (d) => mkdirSync(d, { recursive: true }),
    writeChunk: (p, chunk) => appendFileSync(p, Buffer.from(chunk)),
    chmod: (p, mode) => chmodSync(p, mode),
    remove: (p) => { if (existsSync(p)) rmSync(p); },
    rename: (from, to) => renameSync(from, to),
    exists: existsSync,
    readFile: (p) => readFileSync(p),
    createHash: () => {
      const h = createHash('sha256');
      return { update: (c: Uint8Array) => { h.update(Buffer.from(c)); }, digest: () => h.digest('hex') };
    },
  };
}

/** Runs `<binaryPath> doctor --json` and reports whether it reported a failing check. Failing to
 *  even run doctor (a spawn error, a timeout) is `undefined` — "couldn't check", not "checked and
 *  it failed" — matching PreflightContext.doctorOk's documented default-to-passing semantics; see
 *  bench/service.ts's BenchmarkServiceDeps.runDoctor doc comment for why that distinction
 *  matters. */
function runDoctor(binaryPath: string): boolean | undefined {
  try {
    const res = spawnSync(binaryPath, ['doctor', '--json'], { timeout: 15000 });
    if (res.error || res.status === null) return undefined;
    return res.status === 0;
  } catch {
    return undefined;
  }
}

/** preflight.ts's `installedBuildId`: read from the Steam appmanifest for the game this target's
 *  own `steamAppId` names, using whichever library root a local disk scan actually finds it
 *  under (mirrors the `loadkit:getGameLibrary` handler's own scan below). `steamAppId` is
 *  optional on BenchmarkTarget (a target can exist before its game has one filled in) and this
 *  correctly falls through to null — "unknown", which preflight treats as a mismatch under a
 *  `refuse` policy and surfaces as unverified under `warn` — exactly the same as an unreadable
 *  manifest. */
function getInstalledBuildId(steamAppId: string | undefined): string | null {
  if (!steamAppId) return null;
  const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, preferredSteamRoot());
  if (!root) return null;
  const installed = scanInstalledGames(root, {
    readFile: (p) => readFileSync(p, 'utf-8'),
    readDir: (p) => readdirSync(p),
    exists: existsSync,
  }).find((g) => g.store === 'steam' && g.appId === steamAppId);
  if (!installed?.libraryPath) return null;
  return readInstalledBuildId(steamAppId, installed.libraryPath, { readFile: (p) => readFileSync(p, 'utf-8') });
}

/** Sanitize-then-contain a rigbench recipe id into a directory name under `<benchRootDir>/
 *  <category>`, exactly mirroring runner.ts's runnerCachePath / run.ts's uniqueStatusPath —
 *  `rigbenchRecipeId` comes straight from a blind-cast HTTP feed (targets.ts), same trust level
 *  as every other value that discipline already applies to. */
function safeRecipeDir(category: 'recipes' | 'routes' | 'ladders', rawId: string): string {
  const safe = rawId.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safe || safe.startsWith('.') || safe.includes('..')) {
    throw new Error(`invalid rigbench recipe id: ${rawId}`);
  }
  const base = resolve(join(benchRootDir(), category));
  const full = resolve(join(base, safe));
  if (full !== base + sep + safe && !full.startsWith(base + sep)) throw new Error('path escape');
  return full;
}

/** Writes a served BenchmarkTarget's recipe (and route, if present) verbatim to disk so rigbench
 *  can be pointed at them via `--recipes`/`--routes` — see run.ts's RunDeps.buildArgs doc comment
 *  for the exact argv shape this feeds. May throw on a malformed rigbenchRecipeId; the caller
 *  (bench/service.ts's start()) catches that and reports a 'failed' outcome rather than letting
 *  it escape as a rejected IPC call. */
function materializeRecipe(target: BenchmarkTarget): { recipesDir: string; routesDir?: string } {
  const recipesDir = safeRecipeDir('recipes', target.rigbenchRecipeId);
  mkdirSync(recipesDir, { recursive: true });
  const fileName = `${target.rigbenchRecipeId.replace(/[^A-Za-z0-9._-]/g, '_')}.yaml`;
  writeFileSync(join(recipesDir, fileName), target.recipeBody, 'utf8');
  if (!target.routeBody) return { recipesDir };
  const routesDir = safeRecipeDir('routes', target.rigbenchRecipeId);
  mkdirSync(routesDir, { recursive: true });
  writeFileSync(join(routesDir, fileName), target.routeBody, 'utf8');
  return { recipesDir, routesDir };
}

// NOTE on `--bundles` / `--store`: rigbench's own defaults are `bundles` and `index.sqlite`,
// RELATIVE TO THE PROCESS CWD. Loadkit spawns rigbench detached from an Electron main process whose
// working directory is whatever the desktop environment, Steam, or a shell happened to hand it, so
// leaving them unset does not mean "somewhere sensible" — it means sealed bundles and the sqlite
// index scatter across arbitrary directories and are silently lost. Both are always passed
// explicitly, from inside Loadkit's own data dir. The measured/warm-up split that keeps a discarded
// COLD pass out of the real index is decided in bench/rigbench-argv.ts's buildRunArgv, NOT here —
// see that function's comment for why it was deliberately taken out of this (untested) file.

/** Every distinct `GameResolutionGlobal` this machine's Steam users have set, across every
 *  `userdata/<id>/config/localconfig.vdf`. See bench/ladder.ts for what is done with them and why
 *  disagreement is a refusal rather than a vote.
 *
 *  Fails toward `[]` (which ladder.ts reads as "unset", itself a refusal in game mode) on anything
 *  unreadable — never toward a value, and never by throwing: an unreadable Steam config must not be
 *  able to make Loadkit claim a resolution it has not actually seen. localconfig.vdf is Steam's TEXT
 *  KeyValues format, so it goes through steam/keyvalues.ts, NOT steam/vdf.ts (which is the binary
 *  shortcuts.vdf reader). */
function readGameResolutionGlobals(): string[] {
  try {
    const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, preferredSteamRoot());
    if (!root) return [];
    const users = listSteamUsers(root, { readDirs: (p) => readdirSync(p), exists: existsSync });
    const found: string[] = [];
    for (const user of users) {
      const path = join(user.configDir, 'localconfig.vdf');
      if (!existsSync(path)) continue;
      let parsed;
      try {
        parsed = parseKeyValues(readFileSync(path, 'utf8'));
      } catch (err) {
        console.warn('[loadkit] could not read', path, '—', err);
        continue;
      }
      for (const value of findGameResolutionGlobal(parsed)) {
        if (!found.includes(value)) found.push(value);
      }
    }
    return found;
  } catch (err) {
    console.warn('[loadkit] could not read Steam\'s game-mode display resolution:', err);
    return [];
  }
}

/** The primary display's mode in PHYSICAL pixels — what the game will actually render into, and
 *  therefore the only thing worth comparing against a game's own resolution readback.
 *
 *  Electron reports `Display.size` in DIPs; multiplying by `scaleFactor` converts to real pixels
 *  (on gamescope/SteamOS the factor is 1, so this is a no-op there, but on a HiDPI dev machine it
 *  is the difference between 1512x982 and 3024x1964). Returns null rather than a guess if anything
 *  about the value is unusable — ladder.ts turns that into a refusal. */
async function primaryDisplayMode(): Promise<DisplayMode | null> {
  try {
    // Dynamic import, matching platform.ts's getPlatformInfo verbatim: Electron's `screen` module
    // must not be touched before the app's `ready` event, and a STATIC import would reach it at
    // module load — a throw there is unrecoverable (it happens before any try/catch in this file
    // can run) rather than the null this function otherwise degrades to.
    const { screen } = await import('electron');
    const display = screen.getPrimaryDisplay();
    const scale = typeof display.scaleFactor === 'number' && display.scaleFactor > 0 ? display.scaleFactor : 1;
    const width = Math.round(display.size.width * scale);
    const height = Math.round(display.size.height * scale);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null;
    return { width, height };
  } catch (err) {
    console.warn('[loadkit] could not read the primary display mode:', err);
    return null;
  }
}

/** BenchmarkServiceDeps.prepareLadder — resolve the resolution THIS machine renders at and write
 *  the single-rung ladder rigbench's `--ladder` needs, alongside the materialized recipe/routes
 *  dirs. See bench/ladder.ts for the whole hazard; this function is only the I/O around it.
 *
 *  Never throws: every failure becomes an `{ok:false}` carrying a sentence the renderer prints
 *  verbatim. bench/service.ts guards this again on its own side (safePrepareLadder) — the same
 *  double-guard discipline run.ts established for writeIntent. */
async function prepareLadder(
  target: BenchmarkTarget,
  session: SteamSession,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  try {
    const resolved = resolveRenderResolution({
      display: await primaryDisplayMode(),
      gameResolutionGlobal: readGameResolutionGlobals(),
      session,
    });
    if (!resolved.ok) return resolved;
    console.log('[loadkit] benchmark ladder rung:', resolved.resolution, `(${resolved.detail})`);

    const dir = safeRecipeDir('ladders', target.rigbenchRecipeId);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${target.rigbenchRecipeId.replace(/[^A-Za-z0-9._-]/g, '_')}.yaml`);
    // buildLadderYaml throws on a recipe id or resolution it cannot state exactly, rather than
    // emitting a best-effort file — see its own doc comment.
    writeFileSync(path, buildLadderYaml(target.rigbenchRecipeId, resolved.resolution), 'utf8');
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: `Loadkit could not prepare this benchmark's resolution ladder: ${String(err)}` };
  }
}

function intentPath(): string {
  return intentFilePath(app.getPath('userData'));
}

/** RunDeps.writeIntent / ReattachDeps.writeIntent — plain JSON.stringify, no replacer, matching
 *  run.ts's own round-trip-invariant discipline (isPersistableIntent/toRunIntent) verbatim: a
 *  replacer or a non-JSON store would silently reopen the exact class of bug that module's four
 *  fix rounds closed, outside the one file that can see it. */
function writeIntentFile(intent: RunIntent | null): void {
  const p = intentPath();
  if (intent === null) {
    rmSync(p, { force: true });
    return;
  }
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(intent));
}

/** RunDeps.readIntent — returns whatever JSON is on disk, UNVALIDATED; run.ts's toRunIntent is
 *  the one thing that ever trusts it (see that function's doc comment on why this module must
 *  not pre-validate). */
function readIntentFile(): RunIntent | null {
  try {
    return JSON.parse(readFileSync(intentPath(), 'utf8'));
  } catch {
    return null;
  }
}

/** ReattachDeps.getProcessStartedAt — the OS's own recorded start time for `pid`, ms since epoch,
 *  used to defeat pid recycling (see run.ts's isRecordedProcessAlive doc comment: a bare
 *  liveness check on `pid` alone would read an unrelated, later process that happens to reuse the
 *  same small integer as "the benchmark is still running" forever). Linux reads
 *  `/proc/<pid>/stat` field 22 (starttime, in clock ticks since boot — USER_HZ is 100 on every
 *  real Linux target this runs on, including SteamOS) against `/proc/uptime`; Windows shells out
 *  to PowerShell's `Get-Process` for the same fact, since there is no equivalently cheap sync
 *  syscall available from Node. Any failure (no such process, unreadable /proc entry, PowerShell
 *  unavailable/timed out) fails closed to null — "not alive" — matching
 *  isRecordedProcessAlive's own documented preference for that failure direction over the
 *  alternative (a phantom in-progress run nothing would ever clear). */
function getProcessStartedAt(pid: number): number | null {
  try {
    if (process.platform === 'win32') {
      const res = spawnSync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
        { timeout: 5000 },
      );
      if (res.status !== 0) return null;
      const ms = Date.parse(res.stdout.toString().trim());
      return Number.isFinite(ms) ? ms : null;
    }
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // `comm` (field 2) is parenthesized and can itself contain spaces/parens, so the only safe
    // split point is the LAST ')' — everything after it is fields 3 (state) onward, whitespace
    // separated.
    const closeParen = stat.lastIndexOf(')');
    if (closeParen === -1) return null;
    const rest = stat.slice(closeParen + 2).trim().split(/\s+/);
    // rest[0] is field 3 (state); starttime is field 22, i.e. rest[22 - 3] = rest[19].
    const starttimeTicks = Number(rest[19]);
    if (!Number.isFinite(starttimeTicks)) return null;
    const uptimeSeconds = Number(readFileSync('/proc/uptime', 'utf8').trim().split(/\s+/)[0]);
    if (!Number.isFinite(uptimeSeconds)) return null;
    const CLK_TCK = 100;
    return (Date.now() - uptimeSeconds * 1000) + (starttimeTicks / CLK_TCK) * 1000;
  } catch {
    return null;
  }
}

function lastResultPath(): string {
  return lastResultFilePath(app.getPath('userData'));
}

/** bench/service.ts's `writeLastResult` (fix round 1, Critical). A successful run destroys the
 *  exact renderer that asked for it (see runBenchmark's own destroyWindow call, below), so its
 *  return value can never be delivered over that IPC channel — this file is the only channel that
 *  survives the destroy/recreate cycle, which is the entire reason it exists. Plain
 *  JSON.stringify, no replacer — same round-trip-invariant discipline as writeIntentFile/
 *  writeCachedRelease. Written 0600, same as the release doc and for the same reason (a local
 *  process with userData write access should not be able to plant/tamper with what the next
 *  renderer mount will trust as "the result of the run that just happened"); `mode` on
 *  writeFileSync only applies when the file is CREATED, so the explicit chmodSync afterward
 *  guarantees 0600 on overwrite too.
 *
 *  Fully guarded (fix round 2, Important 1): every one of rmSync/mkdirSync/writeFileSync/
 *  chmodSync was previously unguarded here — `rmSync(p,{force:true})` in particular still throws
 *  on EPERM/EBUSY/EISDIR (`force` only silences "already doesn't exist"), and any of these
 *  throwing propagated straight out of bench/service.ts's start()/reattach() as an unhandled
 *  rejection, breaking the "never rejects" contract the whole feature otherwise keeps. Now
 *  degrades to a logged warning on any failure — bench/service.ts's own safeWriteLastResult is a
 *  second, independent guard at the call site (belt and braces, matching run.ts's established
 *  double-guard discipline for writeIntent), so this function not throwing is a genuine
 *  redundancy, not the only thing standing between a bad write and a crash. */
function writeLastResultFile(result: PersistedResult | null): void {
  try {
    const p = lastResultPath();
    if (result === null) {
      rmSync(p, { force: true });
      return;
    }
    if (!isPersistableResult(result)) {
      // Should be unreachable — `result` is always built from run.ts's own well-typed
      // BenchmarkOutcome, never blind-cast external data — but refusing a write the reader
      // wouldn't accept back is strictly better than silently persisting something that reads as
      // "no result", exactly `safeWriteIntent`'s (run.ts) reasoning for the same guard.
      console.error('[loadkit] refusing to persist a benchmark result that would not survive JSON round-trip');
      return;
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(result), { mode: 0o600 });
    chmodSync(p, 0o600);
  } catch (err) {
    console.warn('[loadkit] failed to persist the benchmark result:', err);
  }
}

/** bench/service.ts's `readLastResult`. Unlike readIntentFile (which returns raw JSON and leaves
 *  validation to run.ts's own toRunIntent, called from inside run.ts by the code that consumes
 *  it), bench/service.ts has no dependency on run.ts at all — it is deliberately Electron- AND
 *  run.ts-decoupled, wired together only here. So this function validates through
 *  run.ts's toPersistedResult itself, at the point untrusted disk JSON is read, mirroring
 *  status.ts's readStatusFile (which validates internally before ever returning) rather than
 *  readIntentFile's defer-to-the-caller pattern — there is no later call site in this codebase
 *  that would do it otherwise. Fails closed to null on anything that doesn't shape up. */
function readLastResultFile(): PersistedResult | null {
  try {
    return toPersistedResult(JSON.parse(readFileSync(lastResultPath(), 'utf8')));
  } catch {
    return null;
  }
}

function reattachBenchmark() {
  return reattach({
    readIntent: readIntentFile,
    writeIntent: writeIntentFile,
    readStatus: (p) => readStatusFile(p, { readFile: (pp) => readFileSync(pp, 'utf8') }),
    clearStatus: (p) => rmSync(p, { force: true }),
    getProcessStartedAt,
  });
}

/** The one wiring of bench/limiter-restore.ts, shared by the launch-time restore and the post-run
 *  restore in runBenchmark so the two can't drift. The journal lives next to the measured store
 *  (rigbench's limiters.JournalPath). The in-progress check is run.ts's read-only isRunInProgress,
 *  the same rule the service's raw reattach() gate applies, but without reattach()'s side effect of
 *  clearing a resolved run's intent (at launch that would lose a crash-recovered result before the
 *  renderer could take it). */
function limiterRestoreDeps(): LimiterRestoreDeps {
  const measuredStorePath = evidencePaths(benchRootDir(), 'measured').storePath;
  const journalPath = join(dirname(measuredStorePath), 'limiters-journal.json');
  return {
    journalPath,
    journalExists: () => existsSync(journalPath),
    runInProgress: async () => isRunInProgress({
      readIntent: readIntentFile,
      readStatus: (p) => readStatusFile(p, { readFile: (pp) => readFileSync(pp, 'utf8') }),
      getProcessStartedAt,
    }),
    cachedRunner: () => {
      const rel = readCachedRelease();
      if (!rel) return null;
      const p = runnerCachePath(rel.version, app.getPath('userData'));
      return existsSync(p) ? p : null;
    },
    storePath: measuredStorePath,
    // Bounded (bench/limiter-restore.ts, runWithTimeout): the check/start IPC handlers await the
    // launch-time restore before touching the benchmark service, so a wedged `rigbench limiters
    // restore` must not be able to hang Press Play for the rest of the app's life.
    run: (bin, args) => runWithTimeout(
      () => spawn(bin, args, { stdio: 'ignore' }) as unknown as ChildLike,
      LIMITER_RESTORE_TIMEOUT_MS,
    ),
    log: (m) => console.warn(m),
  };
}

/** Keeps the app alive while a run has deliberately destroyed every window (final review,
 *  Critical 1). Consulted by the `window-all-closed` handler at the bottom of this file and held
 *  for the whole of runBenchmark below — see bench/quit-guard.ts for the full reasoning, including
 *  why it is released on every exit path. */
const benchmarkQuitGuard = createBenchmarkQuitGuard({
  platform: process.platform,
  getWindowCount: () => BrowserWindow.getAllWindows().length,
  quit: () => app.quit(),
});

/** Press Play's result, carried from the window a run destroys to the one it recreates. */
const benchmarkReveal = createRevealSlot();

/** run.ts's startBenchmark, fully wired: destroying/recreating the ACTUAL BrowserWindow (never
 *  hide/minimize — see run.ts's module header for why), spawning the ACTUAL rigbench binary
 *  detached, and pointing it at the materialized recipe/route directories and a fresh status
 *  path under benchRootDir. `createWindow` reuses the exact same window-creation function the
 *  app's normal startup path uses, so a recreated window gets identical fullscreen/focus/gamepad
 *  wiring — not a second, divergent code path.
 *
 *  Wrapped in benchmarkQuitGuard.guardRun (final review, Critical 1): `destroyWindow` below closes
 *  every BrowserWindow, which is exactly what `window-all-closed` fires on — without this, Electron
 *  quit on the next turn of the event loop and NO UI-triggered run ever completed the sequence
 *  above (no status read, no persisted result, no window restored). The guard suppresses only that
 *  one quit, only for the duration of the run. */
function runBenchmark(
  target: BenchmarkTarget,
  binaryPath: string,
  materialized: { recipesDir: string; routesDir?: string; ladderPath: string; uncap: boolean },
): Promise<BenchmarkOutcome> {
  // Both argv builders — measured and warm-up — come back already correctly paired, so this file
  // makes no measured-vs-warm-up decision it could get wrong (see buildRunArgv). Everything except
  // the status path and the cache-warmed claim is fixed for this run; both of those are decided
  // INSIDE startBenchmark (a fresh unique path per call, and whether the discarded warm-up actually
  // completed), which is why buildArgs is a function rather than an array. See
  // bench/rigbench-contract.test.ts for the guard that runs the result past a real rigbench binary.
  const argv = buildRunArgv({
    recipeId: target.rigbenchRecipeId,
    recipesDir: materialized.recipesDir,
    routesDir: materialized.routesDir,
    ladderPath: materialized.ladderPath,
    benchRootDir: benchRootDir(),
    uncap: materialized.uncap,
  });

  const runDeps: RunDeps = {
    destroyWindow: () => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.destroy();
      }
    },
    createWindow: () => createWindow(),
    spawn: (c, a, o) => spawn(c, a, o) as unknown as RigbenchChild,
    readStatus: (p) => readStatusFile(p, { readFile: (pp) => readFileSync(pp, 'utf8') }),
    clearStatus: (p) => rmSync(p, { force: true }),
    writeIntent: writeIntentFile,
    now: () => Date.now(),
    randomId: () => `${process.pid}-${randomBytes(6).toString('hex')}`,
    command: binaryPath,
    buildArgs: argv.buildArgs,
    statusDir: join(benchRootDir(), 'status'),
    ensureDir: (dir) => { mkdirSync(dir, { recursive: true }); },
    // The discarded warm-up pass — see run.ts's WarmupDeps. run.ts owns its status path, refuses to
    // spawn it at all unless its --bundles/--store genuinely differ from the measured run's, and
    // decides from whether it actually completed whether the measured run may claim --cache-warmed.
    warmup: argv.warmup,
  };
  // Once startBenchmark settles rigbench has exited, so nothing races this: put back anything a
  // hard-killed rigbench (OOM, SIGKILL) left in the game folder now, not at LoadKit's next launch,
  // which on a Steam Machine can be days away. A clean run already cleared its journal (no-op).
  return benchmarkQuitGuard.guardRun(async () => {
    const outcome = await startBenchmark(target, runDeps);
    try {
      return await restoreAfterRun(limiterRestoreDeps(), outcome, () => new Date().toISOString());
    } catch (err) {
      console.warn('[loadkit] post-run frame-limiter restore failed:', err); // never lose the outcome over it
      return outcome;
    }
  });
}

function buildBenchmarkService() {
  return createBenchmarkService({
    loadTargets: () => loadBenchmarkTargets(),
    getPlatform: async () => {
      const p = await getPlatformInfo();
      return { os: p.os, deviceClass: p.deviceClass, session: p.isGameMode ? ('game' as const) : ('desktop' as const) };
    },
    getInstalledBuildId,
    checkPermitted: () => checkBenchmarkPermitted().permitted,
    reattach: reattachBenchmark,
    ensureRunner: () => ensureRunner(buildRunnerDeps()),
    runDoctor,
    materializeRecipe,
    prepareLadder,
    runBenchmark,
    readLastResult: readLastResultFile,
    writeLastResult: writeLastResultFile,
  });
}

/** Set once the pinned-games service exists (it is built after the library service). */
let pinsChanged: (() => void) | null = null;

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
  // Who a session token belongs to, remembered by token fingerprint so it works offline after the first lookup.
  const ownerStore = createJsonFileStore<{ fp: string; userId: string }>({ path: join(dir, 'pin-owner.json'), fs });
  const pinOwner = async (token: string): Promise<string | null> => {
    const fp = createHash('sha256').update(token).digest('hex');
    const known = ownerStore.read();
    if (known?.fp === fp) return known.userId;
    const session = await auth.getSession();
    // getSession answers for whatever token is current; only trust it if that is still this token.
    if (!session || tokenStore.readToken() !== token) return null;
    ownerStore.write({ fp, userId: session.userId });
    return session.userId;
  };
  const library = createLibraryService({
    getToken: tokenStore.readToken,
    readCache: cacheStore.read, writeCache: cacheStore.write,
    readQueue: () => queueStore.read() ?? [], writeQueue: queueStore.write,
    getOwner: pinOwner,
    onPinsChanged: () => pinsChanged?.(),
  });
  const accountSync = createAccountSyncService({ getToken: auth.getToken });
  const steamCachePath = join(dir, 'steam-owned-cache.json');
  const steamCache = createJsonFileStore<SteamOwnedCache>({ path: steamCachePath, fs });
  const steamAccount = createSteamAccountService({
    syncEnabled: () => accountSync.enabled('steam'),
    getToken: auth.getToken, getSession: auth.getSession,
    readCache: steamCache.read, writeCache: steamCache.write,
    clearCache: () => { try { rmSync(steamCachePath, { force: true }); } catch { /* offline cache is best-effort */ } },
    openExternal: (url) => (launchBlocked('browser:steamAccount') ? Promise.resolve() : shell.openExternal(url)),
    steamInstalled: () => buildSteamService().getStatus().steamInstalled,
  });
  const gogStore = createGogAccountStore(join(dir, 'gog-account.bin'), safeStorage);
  const gogLocal = createGogAccountService({
    getToken: auth.getToken, getSession: auth.getSession,
    store: gogStore,
    provider: createGogProvider(), login: openGogLogin,
  });
  const gogCachePath = join(dir, 'gog-cloud-cache.json');
  const gogCache = createJsonFileStore<GogCloudCache>({ path: gogCachePath, fs });
  const gogAccount = createGogSyncService({
    syncEnabled: () => accountSync.enabled('gog'),
    getToken: auth.getToken, getSession: auth.getSession, local: gogLocal, store: gogStore,
    cloud: createGogCloudClient(), readCache: gogCache.read, writeCache: gogCache.write,
    clearCache: () => { rmSync(gogCachePath, { force: true }); },
  });
  const epicStore = createEpicAccountStore(join(dir, 'epic-account.bin'), safeStorage);
  const epicLocal = createEpicLocalService({ getToken: auth.getToken, getSession: auth.getSession, store: epicStore, provider: createEpicProvider(), login: openEpicLogin });
  const epicCachePath = join(dir, 'epic-cloud-cache.json');
  const epicCache = createJsonFileStore<GogCloudCache>({ path: epicCachePath, fs });
  const epicAccount = createEpicSyncService({ getToken: auth.getToken, getSession: auth.getSession, local: epicLocal, store: epicStore, cloud: createEpicCloudClient(), syncEnabled: () => accountSync.enabled('epic'), readCache: epicCache.read, writeCache: epicCache.write, clearCache: () => { rmSync(epicCachePath, { force: true }); } });
  return { auth, library, ownerOf: pinOwner, steamAccount, gogAccount, gogLocal, epicLocal, epicAccount, accountSync };
}

/** Resolve flags ONCE at startup. Constant for the process lifetime, which is what lets every
 *  consumer skip reacting to a mid-session change - toggling beta requires a restart, exactly as
 *  switching a Steam beta branch does. */
function buildFlags() {
  const dir = join(app.getPath('userData'), 'loadkit');
  mkdirSync(dir, { recursive: true });
  const path = flagsPath(app.getPath('userData'));
  const readText = (p: string): string | null =>
    existsSync(p) ? readFileSync(p).toString() : null;
  const writeText = (p: string, s: string): void => { writeFileSync(p, s); };

  // Read once, then REPORTED as well as resolved against: no flag carries the opt-in (none are
  // beta-stage today), so Settings can only render the switch truthfully if the bit itself
  // crosses IPC. See FlagState in shared/flags.ts.
  const betaOptIn = loadBetaOptIn(readText, path);

  const flags = Object.freeze(
    resolveFlags(FLAGS, {
      betaOptIn,
      internalUnlocked: process.env.LOADKIT_INTERNAL === '1',
    }),
  ) as Record<FlagName, boolean>;

  return { flags, betaOptIn, setBeta: (on: boolean) => saveBetaOptIn(writeText, path, on) };
}

/** The Minecraft/Prism service, built per call because whether Prism is installed can change
 *  between calls (the user can install it from Loadkit's own catalog without restarting).
 *
 *  `prismRunner` comes from the catalog entry's sources[] rather than being assumed per platform:
 *  the same reason paths.ts takes a runner instead of guessing. If the catalog has no Prism entry
 *  for this platform there is nothing to launch, so the service is built as not-installed rather
 *  than throwing. */
async function buildMinecraft() {
  const { entries } = await loadCatalog();
  const prism = entries.find((e) => e.id === 'prism-launcher');
  const source = prism ? resolveSource(prism, process.platform) : undefined;
  const runner = source?.runnerType as PrismRunner | undefined;
  const installed = prism && runner ? await buildInstaller(() => {}).isInstalled(prism) : false;
  return createMinecraftService({
    platform: process.platform,
    home: os.homedir(),
    userData: app.getPath('userData'),
    // Never reached when installed is false - getState() short-circuits before touching paths.
    prismRunner: runner ?? 'flatpak',
    prismInstalled: Boolean(installed),
    listDirs: (dir) => (existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
      : []),
    readText: (f) => (existsSync(f) ? readFileSync(f).toString() : null),
    writeText: (f, str) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, str); },
    exists: existsSync,
    spawn: (cmd, args, opts) => spawn(cmd, args, { env: childProcessEnv(), ...(opts as object) }),
    // Supplied only when there IS a Prism catalog entry to build a launch spec from. The
    // service skips them anyway off Linux; this makes the impossible case unrepresentable
    // rather than relying on that.
    ...(prism && runner ? {
      pinToSteam: (tile: Tile) => {
        buildSteamService().addTileToSteam(tileShortcutSpec(tile, prism, os.homedir()));
      },
      // Removal keys off the tile's display name, exactly as removeFromSteam does for apps.
      unpinFromSteam: (tile: Tile) => { buildSteamService().removeTileFromSteam(tile.name); },
    } : {}),
  });
}

// The webContents intents from the evdev gamepad reader (see gamepad/index.ts) are forwarded
// to — scoped like loadkit:installProgress's e.sender.send, not a broadcast to every window.
// Loadkit only ever has the one window open (see the win.focus() comment below), so "the most
// recently created window" is always the right target.
let activeWebContents: Electron.WebContents | null = null;
/** The evdev reader, once it exists: the developer doctor counts its controllers. */
let evdevGamepadReaderRef: { getState(): { devices: unknown[] } } | null = null;

/** Applies the native desktop menu, including standard editing commands. macOS retains it in
 *  fullscreen; Linux/Windows use `null` for fullscreen Game Mode/big-picture — see
 *  `buildAppMenuTemplate`'s own doc comment. Called from `createWindow` (initial decision) and
 *  from `applyPresentation` below so the menu follows runtime presentation changes. */
function applyAppMenu(windowed: boolean): void {
  const template = buildAppMenuTemplate(windowed, {
    onBigPicture: () => applyPresentation('big-picture'),
    onOpenSite: () => { if (launchBlocked('browser:site')) return; shell.openExternal('https://getloadkit.com'); },
  });
  Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);
}

/** Electron sets `ozone-platform` itself on Linux, to what it really uses, also when it picked it from the session. */
function windowSystem(): 'x11' | 'wayland' | 'other' {
  if (process.platform !== 'linux') return 'other';
  return app.commandLine.getSwitchValue('ozone-platform') === 'wayland' ? 'wayland' : 'x11';
}

/** Persists the Presentation override and applies it to every live window (Loadkit only ever has
 *  the one — see `activeWebContents`'s doc comment above) — the same effect the
 *  `loadkit:setPresentation` IPC handler triggers from the renderer's own Presentation control,
 *  factored out so the native menu's "Big Picture" item can trigger the identical path. Re-applies
 *  the platform-specific app-menu decision afterward. */
function applyPresentation(v: Presentation): void {
  writePresentationOverride(app.getPath('userData'), v);
  const platform = detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay(), readDmiProductName());
  const mode = resolveWindowMode({ env: process.env, platform, override: v, savedSize: readWindowSize(app.getPath('userData')) });
  const wantFullscreen = mode.fullscreen;
  for (const w of BrowserWindow.getAllWindows()) {
    // A window that started full screen on Linux would shrink to the display's size (hiddenStart), and that would be
    // saved as the size someone chose.
    if (!mode.fullscreen && process.platform === 'linux' && w.isFullScreen()) {
      // The desktop restores its own size a moment after this event, so this comes after that, and before `rememberSize`.
      w.once('leave-full-screen', () => setTimeout(() => {
        if (!w.isDestroyed() && !w.isFullScreen() && !w.isMaximized()) w.setSize(mode.width, mode.height);
      }, 200));
    }
    w.setFullScreen(wantFullscreen);
    // Keep resizability in sync with the mode so a fullscreen->Desktop-window toggle is
    // immediately resizable (not stuck non-resizable until the next launch re-derives it).
    w.setResizable(!wantFullscreen || windowSystem() === 'wayland');
  }
  applyAppMenu(!wantFullscreen);
}

// --- Steam Input force-apply: the universal fix for the SteamOS Game Mode controller bug ---
// See src/main/steam/force-input.ts for the pure decision/fire functions and the on-hardware
// measurement of why this exists at all. Computed once at module load (env/platform never change
// mid-process): `null` on every non-Linux dev machine and on any launch that isn't via Steam
// itself (no SteamAppId in env), which is the expected, inert state outside a real Steam Machine/
// Deck Game Mode session.
const steamForceInputPlanValue: SteamForceInputPlan | null = steamForceInputPlan(process.env, process.platform);
// Module state (not per-window) purely for the diagnostics snapshot — Loadkit only ever has one
// window, so there is nothing per-window to track here.
let steamForceInputState: {
  lastFiredAt: number | null;
  via: string | null;
  ok: boolean | null;
  count: number;
} = { lastFiredAt: null, via: null, ok: null, count: 0 };
// Guards the startup timer against firing more than once across repeated createWindow() calls
// (app.on('activate') can recreate the window later in the same process).
let steamForceInputStartupTimer: ReturnType<typeof setTimeout> | null = null;
const steamInputArbiter = createSteamInputArbiter({
  force: () => { if (steamForceInputPlanValue) void fireSteamForceInput(steamForceInputPlanValue); },
  pinTo: (appId) => steamForceInputPlanValue ? fireSteamForceInput({ appId, url: `steam://forceinputappid/${appId}` }) : undefined,
  ownApp: () => steamForceInputPlanValue?.appId ?? null,
  release: () => { if (steamForceInputPlanValue) void fireSteamForceInput({ url: STEAM_FORCE_INPUT_RELEASE_URL }); },
  otherGameRunning: () => steamForceInputPlanValue ? scanOtherSteamGame(steamForceInputPlanValue.appId) : Promise.resolve(false),
});

// Uses the arbiter above, or loadkit-engine when that is turned on (steam/handoff.ts). Everything else goes through this.
const steamHandoff = createSteamHandoff({
  arbiter: steamInputArbiter,
  appId: steamForceInputPlanValue?.appId ?? null,
  pid: process.pid,
  displays: [...new Set([':0', process.env['DISPLAY'] || ':0'])],
  windowFocused: () => BrowserWindow.getFocusedWindow() !== null,
  onSteamInput: ({ appId, url, via, error }) => {
    const target = appId === null ? { url } : { url, appId: String(appId) };
    if (error === null) return recordSteamInput(target, { ok: true, via });
    // The engine tried the pipe and the command. What is left is the system's own steam:// handler.
    void shell.openExternal(url).then(
      () => recordSteamInput(target, { ok: true, via: 'open-external' }),
      (openErr) => recordSteamInput(target, { ok: false, via: 'none', error: `${error}; ${String(openErr)}` }),
    );
  },
  onGate: (suspended, via, why) => reportGate(suspended, via, why),
});
/** Whose the pad is just changed. Set with the diagnostics log it writes to. */
let reportGate: (suspended: boolean, via: 'gamescope' | 'focus' | 'failed', why: GateReason) => void = () => undefined;
if (process.platform === 'linux') {
  app.on('browser-window-focus', () => steamHandoff.windowFocusChanged());
  app.on('browser-window-blur', () => steamHandoff.windowFocusChanged());
}

// Report-only on-device test channel (src/main/test-channel): a no-op until whenReady creates it, and
// forever when `<userData>/test-channel` is absent.
let testChannelEmit: TestChannelEmit = () => undefined;
// The suite's launch lock (test-channel/launch-lock.ts): true means refuse this launch (already reported on the channel).
// Every path that starts a game, mod, app or benchmark run asks it first, before anything external happens. Never true
// until whenReady wires it, and never true without BOTH `<userData>/test-channel` and `<userData>/test-channel-no-launch`.
let launchBlocked: (what: string) => boolean = () => false;

/** Fire-and-forget: never awaited by any caller, and forceSteamInput() itself never throws (see
 *  its own doc comment) — this only records the result for the diagnostics snapshot. */
function fireSteamForceInput(target: { url: string; appId?: string }): Promise<void> {
  return forceSteamInput(target, { writePipe: (url) => writeSteamPipe(url), openExternal: (url) => shell.openExternal(url) })
    .then((result) => recordSteamInput(target, result));
}

function recordSteamInput(target: { url: string; appId?: string }, result: ForceSteamInputResult): void {
  steamForceInputState = {
    lastFiredAt: Date.now(),
    via: result.via,
    ok: result.ok,
    count: steamForceInputState.count + 1,
  };
  testChannelEmit({
    t: 'steamInput',
    action: target.url === STEAM_FORCE_INPUT_RELEASE_URL ? 'release' : 'pin',
    appId: target.appId ?? steamForceInputPlanValue?.appId ?? '',
    ok: result.ok,
  });
  if (!result.ok) console.warn('[loadkit] steam force-input failed', result.error);
}

function createWindow(): void {
  // Window mode is auto-detected (see resolveWindowMode in ./window.ts): fullscreen big-picture in
  // Game Mode / on controller-devices (Deck, Steam Machine), a resizable window on the desktop, with
  // a persisted Presentation override. Fullscreen, native-resolution rendering is why the couch path
  // exists at all:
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
  // Platform + the persisted manual override (Task 1: auto window mode) decide windowed vs.
  // fullscreen together — see resolveWindowMode's own doc comment for precedence. `detectPlatform`
  // is called with its explicit-args signature (not the async getPlatformInfo() wrapper) so this
  // stays synchronous: createWindow is invoked as a bare `() => void` both at startup and from
  // bench/run.ts's RunDeps.createWindow, and neither call site awaits it.
  const platform = detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay(), readDmiProductName());
  const override = readPresentationOverride(app.getPath('userData'));
  // Reopen at whatever size the window was last left at. Size only — see window-size-store.ts
  // for why position is deliberately not remembered.
  const savedSize = readWindowSize(app.getPath('userData'));
  const mode = resolveWindowMode({ env: process.env, platform, override, savedSize });
  // Task 3: minimal native menu when windowed, none in fullscreen Game Mode — see applyAppMenu.
  applyAppMenu(!mode.fullscreen);
  playRequests.rendererGone(); // this window's renderer is not listening yet
  const start = hiddenStart(mode, windowSystem(), screen.getPrimaryDisplay().size);
  const win = new BrowserWindow({
    ...start.options,
    // A fixed size pins the window at the size it has now. So one that goes full screen later is fixed after that, and
    // on Wayland it never is: the page would stay small inside the full screen window.
    resizable: !mode.fullscreen || start.fullscreenOnShow || windowSystem() === 'wayland',
    // Matches the app shell's dark background token so the frame isn't a flash of white/black
    // before the renderer paints, in either presentation.
    backgroundColor: '#0b0d11',
    webPreferences: rendererPreferences(join(__dirname, '../preload/index.cjs'), appDocument),
  });
  rendererBoundary.register(win);
  const wc = win.webContents;
  // A reloaded or crashed renderer is not listening until it says so again (preload's onPlayRequest); requests wait for that.
  wc.on('did-start-loading', () => playRequests.rendererGone());
  wc.on('render-process-gone', () => playRequests.rendererGone());
  const windowId = wc.id;
  loadkitWindows.add(windowId);
  win.once('closed', () => loadkitWindows.delete(windowId));
  activeWebContents = wc;

  // Remember the windowed size so the next launch opens at it.
  //
  // `getNormalBounds()`, not `getBounds()`: it reports the RESTORED size while a window is
  // maximized or fullscreen, so maximizing does not overwrite the remembered size with the
  // screen's — and un-maximizing later still lands somewhere sensible. Fullscreen and maximized
  // states are skipped outright as a second belt.
  //
  // Debounced because `resize` fires on every frame of a drag; writing per frame would be
  // hundreds of syncronous writes for one gesture. The timer is cleared on close so a pending
  // write cannot fire against a destroyed window.
  let sizeSaveTimer: NodeJS.Timeout | undefined;
  let shown = false; // before that, the size is one nobody chose
  const rememberSize = () => {
    if (!shown || win.isDestroyed() || win.isFullScreen() || win.isMaximized()) return;
    const { width, height } = win.getNormalBounds();
    writeWindowSize(app.getPath('userData'), { width, height });
  };
  win.on('resize', () => {
    clearTimeout(sizeSaveTimer);
    sizeSaveTimer = setTimeout(rememberSize, 400);
  });
  // A close can beat the debounce, and that is exactly the resize a user most expects to stick.
  win.on('close', () => { clearTimeout(sizeSaveTimer); rememberSize(); });

  win.on('closed', () => { clearTimeout(sizeSaveTimer); if (activeWebContents === wc) activeWebContents = null; });
  const firstShow = createFirstShow(() => {
    if (win.isDestroyed()) return;
    shown = true;
    if (start.fullscreenOnShow) {
      win.once('enter-full-screen', () => { if (!win.isDestroyed()) win.setResizable(false); });
      win.setFullScreen(true);
    }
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
    // Steam Input force-apply (see src/main/steam/force-input.ts): fire once ~1500ms after the
    // window is first shown. Steam logs its own controller-layout activation ~1-2s after launch
    // (measured on-hardware); firing after that wins the race rather than being overwritten by
    // it. `steamForceInputPlanValue` is null on non-Linux/non-Steam-launched runs, so this is a
    // no-op there. Guarded by `steamForceInputStartupTimer` so a later `activate`-triggered
    // `createWindow()` call in the same process doesn't schedule a second startup timer.
    if (steamForceInputPlanValue && !steamForceInputStartupTimer) {
      steamForceInputStartupTimer = setTimeout(() => {
        steamHandoff.claim();
      }, 1500);
    }
  });
  win.on('ready-to-show', () => firstShow.painted());
  wc.ipc.on('loadkit:inputListening', () => firstShow.inputListening());
  win.on('closed', () => firstShow.cancel());
  // Re-fire on focus, at most once per 5s while already holding (steamInputArbiter): Steam
  // re-evaluates the active controller layout on focus changes, e.g. after the user opens the
  // Steam overlay/menu and returns to Loadkit. Never while another Steam game runs: that game owns
  // the controller (a pin here left They Hunger without one, Steam Machine 2026-10-23).
  win.on('focus', () => {
    steamHandoff.claim();
  });
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(appDocument);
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

// The community art source stays OFF until SteamGridDB's API terms have been read (see
// art/resolve.ts) — this is never actually called today. It throws rather than being omitted
// because ArtContext requires it, and resolveArtForEntry already treats a failed fetch as "this
// kind can't be resolved," never fatal.
const fetchToCache = async (): Promise<string> => {
  throw new Error('community art source is not wired up yet');
};

// Must run before the app's `ready` event fires — Electron only accepts privileged-scheme
// registration up to that point (see art/protocol.ts). This is a synchronous, side-effecting
// module-load-time call, not something to unit test directly.
registerArtProtocolScheme();

// DevTools (Linux, developer mode): the remote-debugging switch must be applied before `ready`, and
// only on the relaunch Loadkit itself performs when the person allows DevTools. Read the file once,
// keep that copy for adoptOrCleanup (whenReady), then clear the one-shot `relaunchKeepUntil` so a
// later ordinary start (or crash restart) can neither open the port nor adopt a unit.
let developerStartFile: ReturnType<typeof readDeveloperFileSync> | undefined;
let developerDevtoolsLive = false;

// `--steam-changes=run` is the resident process that restarts Steam to change its settings (steam/closed-changes-run.ts). It does
// its work and exits: no single-instance lock (Loadkit has already quit), no window, tray, updater or catalog.
const steamChangesCli = parseSteamChangesArgv(process.argv);
if (steamChangesCli) void app.whenReady().then(() => runSteamChangesCli(steamChangesCli, closedChangeContext(), steamChangesRunDeps(steamChangesCli.mode === 'run' ? steamChangesCli.pid : 0))).then((code) => app.exit(code), () => app.exit(1));
const gotLock = steamChangesCli ? false : app.requestSingleInstanceLock();
if (!gotLock) {
  if (!steamChangesCli) app.quit();
} else {
  // A Steam tile for a mod runs `Loadkit --play-mod=<id>`: this start, or a second one that hands over to this one and quits.
  const startupLaunch = parseLaunchArgs(process.argv);
  if (startupLaunch.playMod) playRequests.request(startupLaunch.playMod);
  attachSecondInstance(app, playRequests);
  // Only the instance holding the lock may touch developer.json (a second instance must not).
  if (process.platform === 'linux') {
    const userData = app.getPath('userData');
    const startup = runDeveloperStartup({
      readFile: () => readDeveloperFileSync(userData),
      now: () => Date.now(),
      execFileSync,
      appendSwitch: (name, value) => app.commandLine.appendSwitch(name, value),
      writeFile: patch => createDeveloperStore(userData).write(patch),
      warn: (m, err) => console.warn(m, err),
    });
    developerStartFile = startup.file;
    developerDevtoolsLive = startup.live;
    // `--dev-mode` / LOADKIT_DEV_MODE=1: the same as the Settings switch, so no tool turns on.
    if (devModeRequested(process.argv, process.env)) {
      applyDevModeFlag(createDeveloperStore(userData), () => Date.now());
      // Once only: a later app.relaunch() or a game Loadkit starts must not carry the flag on,
      // or turning developer mode off wouldn't last past the next restart.
      stripDevModeFlag(process.argv, process.env);
    }
  }
  app.whenReady().then(async () => {
    // Console-OS UI driven by a gamepad on a TV: the stock "File / Edit / View / Window / Help"
    // menu bar has no pointer to drive it and breaks the full-bleed presentation. Remove it
    // entirely (not just autoHideMenuBar, which still renders it on some platforms/inputs).
    // The app's own UI provides navigation and Escape/Back is already handled in the renderer.
    // No window/mode exists yet at this point in startup, so this is just a safe placeholder —
    // `createWindow` (below, still inside this same whenReady) immediately supersedes it with the
    // real platform/mode decision via `applyAppMenu` (macOS keeps native editing commands;
    // Linux/Windows fullscreen Game Mode stays chromeless).
    Menu.setApplicationMenu(null);
    // The suite's launch lock is wired first, before any window exists or anything can ask to launch (see launchBlocked above).
    // Enabled exactly when createTestChannel will open the channel (the same flag file at the same startup moment); the
    // channel's emit is looked up per call, because the channel is created later. A flag file counts only while it holds this boot's id.
    {
      const flagPath = join(app.getPath('userData'), TEST_CHANNEL_FLAG);
      const channelWanted = flagState(flagPath) === 'current';
      launchBlocked = createLaunchLock({
        flagPath,
        lockPath: join(app.getPath('userData'), TEST_CHANNEL_NO_LAUNCH_FLAG),
        enabled: () => channelWanted,
        emit: (e) => testChannelEmit(e),
      }).blocks;
    }
    // Allowed roots for the loadkit-art:// handler: Steam's own library-cache art (only if a
    // Steam install was actually found on this machine) and our own art-cache directory (not
    // written to by anything yet — the community source is off — but allowlisted now so
    // turning it on later is additive, not another wiring task). Registered once, before the
    // window loads, per art/protocol.ts's own contract (must run after app-ready).
    const steamRootForArt = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, preferredSteamRoot());
    registerArtProtocol([
      ...(steamRootForArt ? [join(steamRootForArt, 'appcache', 'librarycache')] : []),
      artCacheDir(),
    ]);
    const featureFlags = buildFlags();
    registerFlagIpc(ipcMain, {
      getFlags: () => featureFlags.flags,
      getBetaOptIn: () => featureFlags.betaOptIn,
      setBeta: featureFlags.setBeta,
    });

    // Behind the `minecraftTiles` flag, which ships at `internal` stage - so these channels do
    // not exist for anyone without LOADKIT_INTERNAL=1. gatedHandle's first real consumer.
    const mc = featureFlags.flags;
    gatedHandle(ipcMain, mc, 'minecraftTiles', 'loadkit:minecraft:state',
      async () => (await buildMinecraft()).getState());
    gatedHandle(ipcMain, mc, 'minecraftTiles', 'loadkit:minecraft:pin',
      async (_e: unknown, tile: Tile) => (await buildMinecraft()).pin(tile));
    gatedHandle(ipcMain, mc, 'minecraftTiles', 'loadkit:minecraft:unpin',
      async (_e: unknown, key: string) => (await buildMinecraft()).unpin(key));
    gatedHandle(ipcMain, mc, 'minecraftTiles', 'loadkit:minecraft:launch',
      (_e: unknown, tile: Tile) => gateMinecraftLaunch(launchBlocked, async () => { (await buildMinecraft()).launch(tile); }));
    ipcMain.handle('loadkit:getPlatformInfo', () => getPlatformInfo());
    // Task 1: presentation (windowed-desktop vs. fullscreen-big-picture) manual override.
    // `setPresentation` persists then immediately applies to every live window (Loadkit only
    // ever has the one — see `activeWebContents`'s doc comment above), mirroring the
    // `BrowserWindow.getAllWindows()` broadcast idiom already used elsewhere in this file rather
    // than introducing a new module-level `mainWindow` reference.
    ipcMain.handle('loadkit:getPresentation', () => readPresentationOverride(app.getPath('userData')));
    ipcMain.handle('loadkit:setPresentation', (_e, v: Presentation) => { applyPresentation(v); });
    // Returns { apps, source } rather than a bare array: the renderer needs to know whether
    // it is showing the live catalog or the bundled fallback, so it can say so (LOAD-20).
    // renderer/catalog/load.ts reads both fields — the two shapes are a contract.
    ipcMain.handle('loadkit:getCatalog', async () => {
      const { entries, source } = await loadCatalog();
      return { apps: entries, source };
    });
    // Guides are AUTHORED content that did not exist when this binary was built, so unlike the
    // catalog there is no bundled seed to fall back to — the on-disk cache IS the fallback. The
    // cache lives beside the app's other small JSON stores.
    ipcMain.handle('loadkit:getGuides', async () => {
      const file = join(app.getPath('userData'), 'loadkit', 'guides-cache.json');
      return loadGuides({
        readCache: () => readFile(file, 'utf-8').catch(() => null),
        writeCache: async (contents) => {
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, contents, 'utf-8');
        },
      });
    });
    ipcMain.handle('loadkit:getSteamStatus', () => buildSteamService().getStatus());
    // Shared deps for manual-games-store.ts (same shape the loadkit:launchGame handler below
    // already builds for launchManualGame) — factored out here since Task 3 adds three more
    // call sites (getGameLibrary's merge, addManualGame, removeManualGame).
    const manualGamesDeps = () => {
      const userDataDir = app.getPath('userData');
      // Defensively ensure <userData>/loadkit/ exists so a write can never silently no-op on
      // ENOENT (the store swallows write errors). Normally this dir is already created at
      // app-ready by buildFlags/buildAuthAndLibrary, but don't couple to boot order — a
      // recursive mkdir on an existing dir is a no-op.
      mkdirSync(join(userDataDir, 'loadkit'), { recursive: true });
      return { userDataDir, fs: { readFileSync, writeFileSync, existsSync, rmSync } };
    };
    // Signed (operator-approved) catalog for packaged builds, always from the bundled trust (they
    // ignore LOADKIT_CATALOG_CONFIG); an unpackaged dev run honours the variable and otherwise keeps
    // the legacy feed. Once signed mode
    // is selected there is NO path back to the unsigned feed: failures degrade to the last verified
    // cache, then to "temporarily unavailable" (see signed-catalog.ts).
    const catalogConfigPath = resolveCatalogConfigPath({ env: process.env.LOADKIT_CATALOG_CONFIG, isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, warn: message => console.warn(`[loadkit] ${message}`) });
    // The signed mods catalog shares the game catalog's keys, origin and environment but is its own cache, so a
    // problem with one never touches the other. Nothing signed yet (a 404), or no trust configured, means no mods.
    let modsCatalogTrust: ReturnType<typeof modsTrust> | null = null;
    let modsTrustProblem: string | undefined;
    try { if (catalogConfigPath) modsCatalogTrust = modsTrust(readCatalogConfig(catalogConfigPath)); } catch (error) { modsTrustProblem = error instanceof Error ? error.message : 'unreadable'; }
    // Its releases arrive as the game catalog's `mods` extra; the separate mods catalog is asked only while they do not.
    const modsCatalog = createModsCatalog({
      fetch: (input, init) => fetch(input, init), store: createModsCacheStore(app.getPath('userData')),
      trust: modsCatalogTrust, trustProblem: modsTrustProblem, warn: message => console.warn(`[loadkit] ${message}`),
    });
    const modsRefresh = scheduleModsCatalogRefresh(modsCatalog);
    app.on('before-quit', () => modsRefresh.dispose());
    const signedCatalog = catalogConfigPath === null ? null
      : configuredCatalog(app.getPath('userData'), catalogConfigPath, readBundledGameMetadata, () => {
        for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('loadkit:gameCatalogChanged');
      }, extras => { void modsCatalog.acceptExtras(extras); });
    const signedCatalogOrigin = signedCatalog?.catalogOrigin ?? null;
    // Developer mode only: a tester's own unverified recipe files, shown beside the catalog's. Without a verified
    // catalog nothing can be applied, so they are not shown either.
    const recipeDrafts = createRecipeDrafts({
      directory: join(app.getPath('userData'), 'loadkit', 'recipe-drafts'), catalogOrigin: signedCatalogOrigin ?? 'https://invalid.invalid',
      enabled: () => process.platform === 'linux' && readDeveloperFileSync(app.getPath('userData')).unlocked,
      fetch: (input, init) => fetch(input, init),
    });
    const loadCatalogView = async () => {
      const view = signedCatalog ? await signedCatalog.read() : { games: await loadLegacyGames(), status: undefined };
      return view.status && view.status.mode !== 'verified' ? view : { ...view, games: recipeDrafts.merge(view.games) };
    };
    const loadGames = async () => (await loadCatalogView()).games;
    if (signedCatalog) void signedCatalog.start().catch(() => { /* Quit may cancel the initial observation. */ });
    app.on('before-quit', () => signedCatalog?.dispose());
    ipcMain.handle('loadkit:getGameCatalogStatus', () => signedCatalog?.status() ?? null);
    const { auth, library, ownerOf, steamAccount, gogAccount, gogLocal, epicLocal, epicAccount, accountSync } = buildAuthAndLibrary();
    const gameStorage = registerGameStorageIpc(ipcMain, sender => loadkitWindows.has(sender.id));
    const installStateRoot = join(app.getPath('userData'), 'loadkit', 'game-installs');
    const runner = createRunnerService({
      root: join(app.getPath('userData'), 'loadkit', 'runtimes'),
      // Preserve unsupported host values: they cannot match any registry-authorized route.
      host: runnerHost(process.platform, process.arch) ?? { os: process.platform, arch: process.arch } as RunnerPlatform,
      clientVersion: app.getVersion(), env: childProcessEnv(),
      fetch: async (url, signal) => {
        const response = await fetchHttpsOnly(url, 3_600_000, signal);
        return { ok: response.ok, status: response.status, contentLength: Number(response.headers.get('content-length')) || null,
          body: response.body as unknown as AsyncIterable<Uint8Array> | null, url: response.url };
      },
      spawn: (command, args, options) => spawn(command, args, options),
      // {event, code, exitCode?, profileHash?} only: never argv, env or paths. `diagnostics` is created later in this
      // function; the process service swallows a throw from here, so an early event is lost rather than fatal.
      diagnostic: ({ event, code, exitCode, profileHash }) => diagnostics.log.info('runtime.process',
        { event, code, ...(exitCode !== undefined ? { exitCode } : {}), ...(profileHash ? { profileHash } : {}) }),
      onLaunchedChanged: () => steamHandoff.runnerChanged(),
    });
    // Per-game status cache (main/game-status.ts). Built after the managed services, so their
    // onChanged callbacks reach it late-bound; invalidate() before then is a no-op.
    const gameStatusHolder: { service?: GameStatusService } = {};
    const invalidateGameStatuses = () => gameStatusHolder.service?.invalidate();
    // Facts the status map and the job list read without touching disk per game: the last joined library
    // (names for titles) and the owners whose managed installs are listed. Declared early: the install
    // onChanged callbacks below close over them.
    let statusLibrary: { key: string; name: string; recipeIds: string[] }[] = [];
    let statusLibraryByKey = new Map<string, { key: string; name: string; recipeIds: string[] }>();
    let statusOwners: { gog?: string; epic?: string } = {};
    const scopedKeyBase = (key: string) => key.replace(/:installation:[0-9a-f-]{36}$/i, '');
    const gameTitle = (key: string, fallback?: string) => statusLibraryByKey.get(scopedKeyBase(key))?.name || fallback || key;
    // Device-local activity history (main/activity-log.ts) and the Downloads job list, both pushed to the renderer.
    const activityLog = createActivityLog(join(app.getPath('userData'), 'loadkit', 'activity.json'));
    const sendToLoadkitWindows = (channel: string, payload: unknown) => {
      for (const window of BrowserWindow.getAllWindows())
        if (loadkitWindows.has(window.webContents.id)) window.webContents.send(channel, payload);
    };
    // Hidden Linux-only developer mode. Nothing here turns access on; the section only appears
    // after the person unlocks it from Settings. Inert (unavailable) on other platforms.
    const developerPlatform = await getPlatformInfo();
    const developerStore = createDeveloperStore(app.getPath('userData'));
    const developerUser = os.userInfo();
    // Live logs for the SSH session: a file that is written only while developer access is on.
    const developerFileSink = createLogSink(join(app.getPath('userData'), 'logs'),
      { mkdirSync, chmodSync, appendFileSync, statSync, renameSync, rmSync }, () => new Date());
    // The logs tool and the agent read the same lines from memory (tools/recent-logs.ts).
    const developerRecentLogs = createRecentLogs();
    const developerLogSink: typeof developerFileSink = {
      ...developerFileSink,
      write(entry) {
        try { developerRecentLogs.push(JSON.stringify({ t: new Date().toISOString(), ...entry })); } catch { /* never */ }
        developerFileSink.write(entry);
      },
    };
    const developerSsh = createSshServer({
      execFile: (file, args, opts) => promisify(execFile)(file, args, { timeout: opts?.timeout, encoding: 'utf8' }),
      fs: { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync },
      now: () => Date.now(),
      userDataDir: app.getPath('userData'),
      user: developerUser.username,
      uid: developerUser.uid,
      home: developerUser.homedir,
      networkInterfaces: () => os.networkInterfaces(),
      readRoute: () => readFileSync('/proc/net/route', 'utf8'),
      powerMonitor,
      record: entry => developerStore.appendHistory(entry),
      log: m => console.log(m),
      logs: developerLogSink,
      onOff: () => developerStore.write({ devtools: false, relaunchKeepUntil: undefined }),
    });
    // Games pushed here for testing (LOAD-181). Empty unless the Push builds tool is on.
    const pushedGames = createPushedGames({
      dir: join(app.getPath('userData'), 'developer', 'inbox', 'games'),
      fs: {
        mkdirSync, chmodSync, readdirSync: p => readdirSync(p), lstatSync, realpathSync: p => realpathSync(p),
        readFileSync: (p, enc) => readFileSync(p, enc), writeFileSync, openSync, closeSync, rmSync,
        readHead: (p, bytes) => { const fd = openSync(p, 'r'); try { const b = Buffer.alloc(bytes); return b.subarray(0, readSync(fd, b, 0, bytes, 0)); } finally { closeSync(fd); } },
        readTail: (p, bytes) => {
          const fd = openSync(p, 'r');
          try { const size = fstatSync(fd).size; const b = Buffer.alloc(Math.min(size, bytes)); return b.subarray(0, readSync(fd, b, 0, b.length, size - b.length)).toString('utf8'); } finally { closeSync(fd); }
        },
      },
      join, dirname, sep,
      spawn: (file, args, o) => spawn(file, args, { cwd: o.cwd, detached: true, stdio: ['ignore', o.logFd, o.logFd], env: { ...childProcessEnv(), [RUN_ENV]: o.run } }),
      groupAlive, findRuns: findPushedRuns,
      killGroup: (pid, signal) => { process.kill(-pid, signal); },
      setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
      now: () => Date.now(),
      onChanged: () => developerTools.notify(),
      // Home and Games re-read the library on this event, so a push shows up without leaving the screen.
      onLibraryChanged: () => { try { sendToLoadkitWindows('loadkit:libraryChanged', undefined); } catch { /* a closing window must not break the action */ } },
      log: m => console.warn(m),
    });
    // The developer tools (LOAD-171). Each has its own switch and starts off; see tools/service.ts.
    const developerTools = createDeveloperTools({
      store: developerStore,
      recentLogs: developerRecentLogs,
      exportLogs: lines => exportRecentLogs(lines, { dir: join(app.getPath('userData'), 'logs'), now: () => new Date(), mkdirSync, writeFileSync, join }),
      keepAwake: createKeepAwake({
        spawn: (file, args) => spawn(file, args, { stdio: 'ignore' }),
        blocker: { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: id => powerSaveBlocker.stop(id) },
        onChanged: () => developerTools.notify(),
        log: m => console.warn(m),
      }),
      agent: createAgentServer({
        runtimeDir: process.env.XDG_RUNTIME_DIR,
        uid: developerUser.uid,
        pid: process.pid,
        alive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } },
        fs: { mkdirSync, chmodSync, lstatSync, writeFileSync, renameSync, rmSync, readdirSync: (p) => readdirSync(p), symlinkSync: (t, p) => symlinkSync(t, p), readlinkSync: (p) => readlinkSync(p, 'utf8') },
        join,
        createServer: listener => createHttpServer(listener),
        randomToken: () => randomBytes(32).toString('base64url'),
        ui: createAgentUi(() => activeWebContents, async () => (process.platform === 'linux' ? steamHandoff.suspended() : false)),
        games: {
          list: () => developerTools.listGames(),
          play: (id, track, build) => developerTools.playGame(id, track, build),
          stop: id => developerTools.stopGame(id),
          log: id => developerTools.gameLog(id),
        },
        logs: () => developerRecentLogs.snapshot(),
        now: () => Date.now(),
        onChanged: () => developerTools.notify(),
        log: m => console.warn(m),
      }),
      games: pushedGames,
      inbox: createPushInbox({
        dir: join(app.getPath('userData'), 'developer', 'inbox'),
        fs: {
          mkdirSync, chmodSync, readdirSync, lstatSync, rmSync,
          readFileSync: (p, enc) => readFileSync(p, enc),
          readHead: (p, bytes) => { const fd = openSync(p, 'r'); try { const b = Buffer.alloc(bytes); const n = readSync(fd, b, 0, bytes, 0); return b.subarray(0, n); } finally { closeSync(fd); } },
        },
        join,
        hashFile: p => new Promise((resolve, reject) => {
          const h = createHash('sha256');
          createReadStream(p).on('data', c => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
        }),
      }),
      doctor: () => runDeviceDoctor({
        run: (file, args) => promisify(execFile)(file, args, { timeout: 10_000, encoding: 'utf8' }).then(r => r.stdout),
        readFile: p => readFileSync(p, 'utf8'),
        lanSshProblem: () => developerSsh.unavailableReason(),
        controllers: () => { try { return evdevGamepadReaderRef?.getState().devices.length ?? null; } catch { return null; } },
        keepAwake: () => developerTools.status().keepAwake.active,
        user: developerUser.username,
        now: () => Date.now(),
      }),
      runBuild: createRunBuild({
        chmod: chmodSync,
        spawn: (file, args, env) => spawn(file, args, { detached: true, stdio: 'ignore', env }),
        env: process.env,
        releaseLock: () => app.releaseSingleInstanceLock(),
        retakeLock: () => { app.requestSingleInstanceLock(); },
        quit: () => app.quit(),
        log: m => console.warn(m),
      }),
      runBlocked: () => (developerPlatform.isGameMode
        ? 'In Game Mode, Steam only shows the build it started. Switch to Desktop Mode to run a pushed build.'
        : null),
      setInterval: (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; },
      clearInterval: h => clearInterval(h as ReturnType<typeof setInterval>),
      now: () => Date.now(),
    });
    const developerService = createDeveloperService({
      tools: developerTools,
      platform: developerPlatform,
      store: developerStore,
      ssh: developerSsh,
      user: developerUser.username,
      keys: createKeyStore(join(app.getPath('userData'), 'developer', 'ssh', 'authorized_keys'),
        { readFileSync, writeFileSync, mkdirSync, chmodSync, renameSync, rmSync, statSync }, developerUser.homedir),
      existingKeys: () => existingKeyLines(developerUser.homedir, { readFileSync }),
      createPairing: hooks => createPairingServer({
        listen: createHttpServer, isPrivate: isPrivateIPv4, randomCode: randomPairingCode, now: () => Date.now(), ...hooks,
      }),
      clearLogs: () => developerLogSink.clear(),
      devtoolsLive: developerDevtoolsLive,
      // Release the single-instance lock first so the relaunched process can take it as soon as
      // this one exits. AppImage: process.execPath is inside the mount that disappears on exit.
      relaunch: createDevtoolsRelaunch({
        target: currentRelaunchTarget,
        scheduleSteam: appId => scheduleSteamRelaunch(appId, { log: m => console.warn(m) }),
        releaseLock: () => app.releaseSingleInstanceLock(),
        // Never with --play-mod, nor (for a start from a mod's tile) that tile's ids in the environment the new process inherits.
        relaunch: (target) => {
          adoptRelaunchEnv(process.env, target);
          app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE, args: target.args } : { args: target.args });
        },
        // app.quit(), not app.exit(): before-quit runs, arming the exit killer and watchdog.
        quit: () => app.quit(),
        log: m => console.warn(m),
      }),
      logScriptPath: () => developerSsh.logScriptPath,
      firewall: port => detectFirewall((file, args) => promisify(execFile)(file, args, { timeout: 10_000, encoding: 'utf8' }), port),
      address: () => privateIPv4(os.networkInterfaces(), () => readFileSync('/proc/net/route', 'utf8')),
    });
    if (developerPlatform.os === 'linux') {
      // Access always starts off: stop any unit a previous (killed) Loadkit left running, and stop
      // ours when Loadkit quits. `RuntimeMaxSec` on the unit is the backstop for a hard kill.
      void developerSsh.adoptOrCleanup(developerStartFile ?? developerStore.read());
      // The DevTools relaunch keeps the unit running (and its end time) for the next start to adopt.
      app.on('before-quit', () => onBeforeQuit(developerService, developerSsh));
      // Tools the person left on come back (only while developer mode is on); all stop on quit.
      void developerTools.resume();
      app.on('before-quit', () => { void developerTools.shutdown(); });
    }
    registerDeveloperIpc(ipcMain, { service: developerService, platform: developerPlatform, tools: developerTools });
    developerService.onChanged(status => { try { sendToLoadkitWindows('loadkit:developer:changed', status); } catch { /* a closing window must not break the action */ } });
    const pinnedGames = createPinnedGamesService({
      getToken: auth.getToken,
      path: join(app.getPath('userData'), 'loadkit', 'pinned-games.json'),
      library,
      notify: keys => { try { sendToLoadkitWindows('loadkit:pinnedGames:changed', keys); } catch { /* a closing window must not break the action */ } },
    });
    pinsChanged = () => { void pinnedGames.publish(); };
    // The mods a person added, as part of their account, and which of them each device has installed (main/mods/library-sync.ts).
    const modLibraryDir = join(app.getPath('userData'), 'loadkit');
    const modLibraryFs = { readFileSync, writeFileSync, existsSync, rmSync };
    const modLibraryCache = createJsonFileStore<{ owner: string; mods: string[] }>({ path: join(modLibraryDir, 'mod-library-cache.json'), fs: modLibraryFs });
    const modLibraryQueue = createJsonFileStore<QueuedModWrite[]>({ path: join(modLibraryDir, 'mod-library-queue.json'), fs: modLibraryFs });
    const modLibraryPath = join(modLibraryDir, 'mod-library.json');
    const warnModLibrary = (message: string) => console.warn(`[loadkit] ${message}`);
    const modLibraryBackfilled = createBackfillMarker(join(modLibraryDir, 'mod-library-backfilled.json'), warnModLibrary);
    let libraryDevice: { id: string; name: string } | undefined;
    const modLibraryDevice = () => (libraryDevice ??= { id: getLibraryDeviceId(app.getPath('userData')), name: libraryDeviceName(os.hostname()) });
    const modLibrary = createModLibrarySync({
      getToken: auth.getToken, getOwner: ownerOf,
      device: modLibraryDevice,
      readLocal: () => readLocalPins(modLibraryPath), writeLocal: ids => writeLocalPins(modLibraryPath, ids),
      readQueue: () => modLibraryQueue.read() ?? [], writeQueue: modLibraryQueue.write,
      readCache: modLibraryCache.read, writeCache: modLibraryCache.write,
      installedModIds: async () => (await mods.installedMods()).map(m => m.modId),
      backfillDone: modLibraryBackfilled.done, markBackfilled: modLibraryBackfilled.mark,
      warn: warnModLibrary,
    });
    const recordActivity = (entry: Parameters<typeof activityLog.record>[0]) => {
      activityLog.record(entry);
      try { sendToLoadkitWindows('loadkit:activity:changed', activityLog.list(100)); } catch { /* a closing window must not break the action */ }
    };
    const currentJobs = () => listJobs(
      { list: () => managedGog.views(statusOwners.gog) }, { list: () => managedEpic.views(statusOwners.epic) },
      key => gameTitle(key, ''));
    // Same coalescing as game-status.ts: progress ticks must not flood the renderer, and unchanged lists are skipped.
    let jobsTimer: ReturnType<typeof setTimeout> | undefined;
    let jobsLastPushed: string | undefined;
    const scheduleJobsPush = () => {
      if (jobsTimer) return;
      jobsTimer = setTimeout(() => {
        jobsTimer = undefined;
        const jobs = currentJobs();
        const serialized = JSON.stringify(jobs);
        if (serialized === jobsLastPushed) return;
        jobsLastPushed = serialized;
        sendToLoadkitWindows('loadkit:jobs:changed', jobs);
      }, 250);
    };
    // Terminal install transitions become history lines once each (main/job-transitions.ts). Built after both
    // managed services exist, seeded with the jobs already in their journals; earlier callbacks skip it.
    const jobTransitions: { note?: ReturnType<typeof createJobTransitionTracker> } = {};
    const noteJobTransition = (job: ManagedGameInstall) => {
      const kind = jobTransitions.note?.(job);
      if (!kind) return;
      const gameKey = `${job.store}:${job.gameId}`;
      recordActivity({ kind, gameKey, title: gameTitle(gameKey, job.name),
        ...(kind !== 'install-finished' && job.message ? { detail: job.message } : {}) });
    };
    const sendToOwner = createOwnerUpdates({ getToken: auth.getToken, getOwner: ownerOf, send: sendToLoadkitWindows });
    let managedGog: ManagedGogInstallService;
    let gogJobJournal: InstallJournal | undefined;
    let epicJobJournal: InstallJournal | undefined;
    try {
      const installJournal = await openInstallJournal(join(installStateRoot, 'jobs.json'));
      gogJobJournal = installJournal;
      await migrateLegacyInstallJobs(installJournal, { verifyReady: runner.verifyLegacy });
      managedGog = createManagedGogInstallService({
        runner, platform: process.platform, arch: process.arch, locale: app.getLocale(), journal: installJournal, local: gogLocal,
        getSession: auth.getSession, getStorage: gameStorage.get,
        inspectStorage: (path, expected) => inspectGameFolder(path, expected),
        ensureBackend: async () => {
          const artifact = gogBackendArtifact(process.platform, process.arch);
          if (!artifact) throw new Error('No managed GOG download backend is available for this system.');
          return ensureGogBackend(join(app.getPath('userData'), 'loadkit', 'backends'), artifact, async url => {
            const response = await fetchHttpsOnly(url, 600_000);
            return { ok: response.ok, arrayBuffer: () => response.arrayBuffer() };
          });
        },
        createDownloader: artifact => createGogDownloader(artifact, installStateRoot),
        stateRoot: installStateRoot,
        verifyInstall: (job, downloader, options) => job.identity.contentPlatform === 'osx'
          ? verifyNativeMacGogInstall(job, installStateRoot, downloader, options)
          : verifyLinuxProtonGogInstall(job, installStateRoot, downloader, options),
        onChanged: (job, owner) => {
          sendToOwner('loadkit:gameInstall:changed', job, owner);
          invalidateGameStatuses();
          noteJobTransition(job); scheduleJobsPush();
        },
      });
      await managedGog.recoverLogins().catch(() => console.warn('[loadkit] could not check for leftover GOG logins'));
    } catch (error) {
      // A damaged journal must not make the rest of Loadkit unusable. Leave it untouched so it
      // can be inspected or recovered, hide its unverified launch routes, and fail install
      // mutations with a stable user-facing explanation.
      console.error('[loadkit] managed install history unavailable', error);
      managedGog = createUnavailableManagedGogInstallService();
    }
    // Managed Epic (Legendary backend). Its journal is separate from GOG's: one damaged file never disables the other store.
    const epicHeroicDeps = {
      readFile: (p: string) => readFileSync(p, 'utf-8'), exists: existsSync, homeDir: os.homedir,
      appDataDir: () => app.getPath('appData'), env: (k: string) => process.env[k],
      isDirectory: (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } },
    };
    let epicBackendPromise: Promise<LegendaryBackend> | undefined;
    /** Provisioned lazily; the first creation also sweeps session files a crash may have left behind. */
    const epicBackend = () => epicBackendPromise ??= (async () => {
      const artifact = legendaryBackendArtifact(process.platform, process.arch);
      if (!artifact) throw new LegendaryError('backend');
      const pinned = await ensurePinnedBackend(join(app.getPath('userData'), 'loadkit', 'backends'), artifact, 'legendary', async url => {
        const response = await fetchHttpsOnly(url, 600_000);
        return { ok: response.ok, arrayBuffer: () => response.arrayBuffer() };
      });
      const backend = createLegendaryBackend({ backend: pinned, stateRoot: join(app.getPath('userData'), 'loadkit', 'epic-backend') });
      await backend.sweep().catch(() => { /* best effort: leases rewrite their own session file */ });
      return backend;
    })().catch(error => { epicBackendPromise = undefined; throw error; });
    let managedEpic: ManagedEpicInstallService;
    try {
      epicJobJournal = await openInstallJournal(join(installStateRoot, 'epic-jobs.json'), { store: 'epic' });
      managedEpic = createManagedEpicInstallService({
        runner, platform: process.platform, arch: process.arch, locale: app.getLocale(),
        journal: epicJobJournal, local: epicLocal,
        getSession: auth.getSession, resolveOwner: () => epicLocal.resolveOwner(), getStorage: gameStorage.get,
        inspectStorage: (path, expected) => inspectGameFolder(path, expected),
        backend: epicBackend, heroic: epicHeroicDeps, processes: { listProcesses: listProcfsProcesses },
        ownProcessPaths: [join(app.getPath('userData'), 'loadkit', 'backends')],
        stateRoot: installStateRoot,
        onChanged: (job, owner) => {
          sendToOwner('loadkit:epicInstall:changed', job, owner);
          invalidateGameStatuses();
          noteJobTransition(job); scheduleJobsPush();
        },
      });
    } catch (error) {
      console.error('[loadkit] managed Epic install history unavailable', error);
      managedEpic = createUnavailableManagedEpicInstallService();
    }
    jobTransitions.note = createJobTransitionTracker([...(gogJobJournal?.list() ?? []), ...(epicJobJournal?.list() ?? [])]);
    const managedAccess = createManagedAccess({ auth, local: gogLocal, readyJob: managedGog.readyJob, runner,
      epic: { local: epicLocal, readyJob: managedEpic.readyJob, hasJob: managedEpic.hasJob },
      // Invoked by later recipe requests after applyJournalDeps has been initialized.
      hasUnscopedRecipeHistory: gameKey => readJournal(applyJournalDeps()).some(record => record.gameKey === gameKey),
    });
    // Per-game launch profiles (managed GOG and Epic installations only). The store is keyed by the installation job id.
    const launchProfileStore = createLaunchProfileStore(join(app.getPath('userData'), 'loadkit', 'launch-profiles.json'));
    const journalOf = (job: InstallJob) => job.identity.store === 'epic' ? epicJobJournal : gogJobJournal;
    const currentJob = (job: InstallJob) => journalOf(job)?.list().find(value => value.id === job.id);
    const launchProfiles = createLaunchProfileService({
      store: launchProfileStore, registry: builtInRunnerRegistry,
      findJob: async (kind, gameId, installDir) => {
        const owner = kind === 'gog' ? (await auth.getSession().catch(() => null))?.userId
          : await managedEpicOwner({ getSession: () => auth.getSession(), resolveOwner: () => epicLocal.resolveOwner() });
        if (!owner) return undefined;
        return pickInstallJob((kind === 'gog' ? gogJobJournal : epicJobJournal)?.list() ?? [], { store: kind, owner, gameId, installDir });
      },
      refresh: currentJob,
      isLaunched: id => runner.processes.isLaunched(id),
      communityFix: job => runner.communityFix(job),
      // The only way to switch a Proton build: it holds the installation lease and heals an interrupted earlier switch.
      switchRunner: (job, releaseId, options, signal) => {
        const journal = journalOf(job);
        if (!journal) return Promise.reject(new Error('Install history is unavailable.'));
        return switchInstallationRunner({ runner, journal, jobId: job.id, releaseId, options, signal });
      },
      // Every launch of a managed umu install heals an interrupted earlier switch first, even when no switch is wanted.
      reconcile: async job => {
        const journal = journalOf(job);
        if (journal) await reconcileInstallationRunner({ runner, journal, jobId: job.id });
      },
    });
    registerLaunchProfileIpc(ipcMain, launchProfiles, sender => loadkitWindows.has(sender.id));
    registerManagedGameInstallIpc(ipcMain, managedGog, sender => loadkitWindows.has(sender.id));
    registerManagedEpicInstallIpc(ipcMain, managedEpic, sender => loadkitWindows.has(sender.id), async () => (await auth.getSession())?.userId);
    registerGogIpc(ipcMain, gogAccount, sender => loadkitWindows.has(sender.id));
    registerGogIpc(ipcMain, epicAccount, sender => loadkitWindows.has(sender.id), 'epic');
    const battleNetDeps = (): BattleNetDeps => ({
      platform: process.platform, home: os.homedir(), env: process.env,
      read: readFileSync,
      isDirectory: path => { try { return statSync(path).isDirectory(); } catch { return false; } },
      isFile: path => { try { return statSync(path).isFile(); } catch { return false; } },
      size: path => statSync(path).size,
    });
    const guardGameRequest = (event: Electron.IpcMainInvokeEvent) => {
      if (!loadkitWindows.has(event.sender.id) || event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted game request.');
    };
    ipcMain.handle('loadkit:battleNetStatus', event => { guardGameRequest(event); return ({ supported: ['darwin', 'win32'].includes(process.platform), installed: !!battleNetLauncher(battleNetDeps()) }); });
    ipcMain.handle('loadkit:openBattleNet', event => { guardGameRequest(event); return gateLaunchBattleNet(launchBlocked, async () => openBattleNet(battleNetDeps(), shell.openPath)); });
    ipcMain.handle('loadkit:getBattleNet', event => { guardGameRequest(event); return gateOpenPage(launchBlocked, 'battleNetDownload', () => shell.openExternal('https://download.battle.net/en-us/desktop')); });
    const gameMetadata = createGameMetadata(join(app.getPath('userData'), 'loadkit', 'game-metadata.json'));
    // Managed Epic games are listed for the same owner their launch resolves (live session, or offline the stored account).
    const scanRecipeInstalls = (managedUserId?: string, epicOwnerId?: string) => {
      const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, preferredSteamRoot());
      const steamInstalled = root
        ? scanInstalledGames(root, {
            readFile: (p) => readFileSync(p, 'utf-8'),
            readDir: (p) => readdirSync(p),
            exists: existsSync,
          })
        : [];
      // A missing/absent Legendary config fails soft to [] (see scanEpicGames), so a
      // Steam-only machine is unaffected by this addition.
      const epicInstalled = scanEpicGames({
        readFile: (p) => readFileSync(p, 'utf-8'),
        exists: existsSync,
        homeDir: os.homedir,
        appDataDir: () => app.getPath('appData'),
        env: (k) => process.env[k],
      });
      // Manually-added games (Task 3): mapped via manualGamesToInstalled so appId===ManualGame.id
      // — the seam loadkit:launchGame's store==='manual' branch resolves back by id. No
      // Steam-cache art exists for these, which is fine: CoverArt falls back to the name.
      const manual = manualGamesToInstalled(readManualGames(manualGamesDeps()));
      // A managed Epic game hides its Heroic-scanned twin (and is marked `alsoIn: 'heroic'`).
      const managedEpicInstalled = managedEpic.installed(epicOwnerId).map(game => ({ ...game, managed: true }));
      return { root, installed: preferManagedEpic([...steamInstalled, ...epicInstalled, ...scanBattleNet(battleNetDeps()), ...managedGog.installed(managedUserId), ...managedEpicInstalled, ...manual, ...pushedGames.installed()]) };
    };
    const recipeInstalls = async () => {
      const userId = (await auth.getSession())?.userId;
      return scanRecipeInstalls(userId, await managedEpicOwner({ getSession: async () => userId ? { userId } : null, resolveOwner: () => epicLocal.resolveOwner() })).installed;
    };
    const buildGameStatuses = () => {
      const service = createGameStatusService({
        listManagedJobs: () => [...managedGog.views(statusOwners.gog), ...managedEpic.views(statusOwners.epic)],
        journalRecords: () => readJournal(applyJournalDeps()).map(record => ({ gameKey: scopedKeyBase(record.gameKey), recipeId: record.recipeId, recoveryNeeded: !!record.recovery })),
        applicableRecipeIds: key => statusLibraryByKey.get(key)?.recipeIds ?? [],
        gameKeys: () => statusLibrary.map(row => row.key),
      });
      service.onChange(statuses => {
        for (const window of BrowserWindow.getAllWindows())
          if (loadkitWindows.has(window.webContents.id)) window.webContents.send('loadkit:gameStatuses:changed', statuses);
      });
      return service;
    };
    gameStatusHolder.service = buildGameStatuses();
    ipcMain.handle('loadkit:getGameLibrary', async () => {
      const accountToken = auth.getToken();
      const accountRevision = steamAccount.getEpoch();
      const gogRevision = gogAccount.getEpoch();
      const epicRevision = epicAccount.getEpoch();
      const deviceClass = detectDeviceClass(process.platform, process.env, os.cpus(), readDmiProductName());
      // Mod tiles are read alongside the game join, not after it. What is installed cannot always be read: then no mod tiles at all
      // rather than tiles that wrongly say "not on this device".
      const modTiles = mods.libraryEntries().catch(error => {
        console.warn(`[loadkit] mod tiles skipped: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      });
      const [catalogView, session, owned, gogOwned, epicOwned] = await Promise.all([
        loadCatalogView(), auth.getSession(), steamAccount.getLibrary(), gogAccount.getLibrary(), epicAccount.getLibrary(),
      ]);
      const games = catalogView.games;
      const epicOwnerId = await managedEpicOwner({ getSession: async () => session, resolveOwner: () => epicLocal.resolveOwner() });
      const { root, installed } = scanRecipeInstalls(session?.userId, epicOwnerId);
      const joined = joinLibrary(installed, games, deviceClass, owned.games, gogOwned.games, epicOwned.games).map(entry => {
        if (!entry.owned) return entry;
        if (entry.owned.store === 'epic') return { ...entry, owned: { ...entry.owned, source: epicOwned.source, lastSyncedAt: epicOwned.connection?.lastSyncedAt ?? null, status: epicOwned.connection?.status } };
        if (entry.owned.store === 'gog') return { ...entry, owned: { ...entry.owned,
          source: gogOwned.source, lastSyncedAt: gogOwned.connection?.lastSyncedAt ?? null,
          status: gogOwned.connection?.status } };
        return { ...entry, owned: { ...entry.owned, source: owned.source,
          lastSyncedAt: owned.connection?.lastSyncedAt ?? null, status: owned.connection?.status } };
      });
      const result = root ? await enrichLibraryArt(joined, join(root, 'appcache', 'librarycache'), {
        walk, mtime: (p) => statSync(p).mtimeMs, fetchToCache,
      }) : joined;
      const enriched = await gameMetadata.enrich(result);
      // Scanning and artwork can finish after disconnect/account switching too.
      const finalRows = accountToken === auth.getToken() && accountRevision === steamAccount.getEpoch() && gogRevision === gogAccount.getEpoch() && epicRevision === epicAccount.getEpoch()
        ? enriched : joinLibrary(scanRecipeInstalls().installed, games, deviceClass);
      const attached = attachCatalogStatus(finalRows, catalogView.status);
      // Fixes in a read-only catalog are guidance Loadkit cannot apply, so they never count (same rule as Home's shelf). Nor do a tester's drafts.
      statusLibrary = attached.map(entry => ({ key: libraryGameKey(entry), name: libraryIdentity(entry).name,
        recipeIds: entry.catalogStatus?.mode === 'read-only' ? [] : entry.applicableRecipes.filter(recipe => recipe.trust !== 'unverified').map(recipe => recipe.id) }));
      statusLibraryByKey = new Map(statusLibrary.map(row => [row.key, row]));
      statusOwners = { gog: session?.userId, epic: epicOwnerId };
      invalidateGameStatuses();
      scheduleJobsPush();
      // Mods get their tiles after everything that treats entries as games (art, metadata, fixes, status) has run.
      return joinModEntries(attached, await modTiles, games);
    });
    ipcMain.handle('loadkit:listJobs', event => { guardGameRequest(event); return currentJobs(); });
    ipcMain.handle('loadkit:listActivity', (event, limit?: unknown) => {
      guardGameRequest(event);
      return activityLog.list(typeof limit === 'number' && Number.isFinite(limit) ? limit : undefined);
    });
    ipcMain.handle('loadkit:getGameStatuses', event => { guardGameRequest(event); return gameStatusHolder.service!.get(); });
    // Native file picker: the ONLY source of a manual game's exec path (security: no shell, no
    // free-text path entry from the renderer). BrowserWindow.getFocusedWindow() can be null if
    // called from a non-window context; getAllWindows()[0] covers that.
    ipcMain.handle('loadkit:pickGameExecutable', async () => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    });
    ipcMain.handle('loadkit:addManualGame', (_e, input: { exec: string; name?: string }) => {
      const built = buildManualGame(input, { exists: existsSync, basename: (p) => parse(p).name, makeId: () => randomUUID() });
      if (!built.ok) return built;
      persistManualGame(manualGamesDeps(), built.game);
      return built;
    });
    ipcMain.handle('loadkit:removeManualGame', (_e, id: string) => {
      removeManualGameRecord(manualGamesDeps(), id);
    });

    // --- Task 5: apply-engine IPCs (plan/apply/revert/status a recipe's config-edit/artifact
    // steps) — DISTINCT region, kept self-contained so a concurrent editor of the handlers
    // above/below this block doesn't collide with it. Real fs/fetch/sha256, no recipe-supplied
    // code ever executes (see main/apply/config-edit.ts + artifact.ts: the engine only knows a
    // fixed vocabulary of key-set / https+sha256-verified-download).
    const applyPlanDeps = (): PlanRecipeDeps => ({
      readFile: (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : null),
      exists: (p) => existsSync(p),
    });
    // Same shape as manualGamesDeps() above (userData/loadkit/*.json, fail-soft fs), plus
    // mkdirSync — journal.ts's JournalFsLike needs it to create userData/loadkit/ itself.
    const applyJournalDeps = () => {
      const userDataDir = app.getPath('userData');
      mkdirSync(join(userDataDir, 'loadkit'), { recursive: true });
      return { userDataDir, fs: { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync } };
    };
    const signedDownloader = createSignedArtifactDownloader({
      stagingDir: join(app.getPath('userData'), 'loadkit', 'download-staging'),
      // An unreadable trust leaves no origin: hosted downloads then fail closed (the catalog is
      // unavailable in that case anyway).
      catalogOrigin: signedCatalogOrigin ?? 'https://invalid.invalid',
    });
    const applyEngineDeps = (gameKey: string): ApplyDeps => ({
      ...applyPlanDeps(),
      readFileBytes: (p) => (existsSync(p) ? readFileSync(p) : null),
      writeFileBytes: (p, b) => writeFileSync(p, b),
      // MUST be idempotent on a missing file (main/apply/index.ts's ApplyDeps.deleteFile doc
      // note) — {force:true} so a restore-on-failure/revert call for a backup whose write never
      // actually happened can't throw.
      deleteFile: (p) => rmSync(p, { force: true }),
      writeFile: (p, s) => writeFileSync(p, s),
      // Signed mode: recipes install ONLY through the pinned, size-capped, hash-verified signed
      // download. The plain fetch is made unreachable so no code path can fetch an unpinned URL.
      fetch: signedCatalog
        ? () => Promise.reject(new Error('Unsigned downloads are disabled while the signed catalog is active.'))
        : (url) => recipeFetch(url),
      ...(signedCatalog ? { downloadVerified: signedDownloader } : {}),
      sha256: (b) => createHash('sha256').update(b).digest('hex'),
      mkdirSync: (p, o) => mkdirSync(p, o),
      rename: (from, to) => renameSync(from, to),
      journal: applyJournalDeps(),
      gameKey,
      now: () => new Date().toISOString(),
    });
    const applyRevertDeps = (gameKey: string, installationId?: string): RevertDeps => ({
      gameKey,
      ...(installationId ? { profiles: launchProfileStore, installationId } : {}),
      writeFileBytes: (p, b) => writeFileSync(p, b),
      deleteFile: (p) => rmSync(p, { force: true }),
      // `rmdir` WITHOUT recursive: it fails on a non-empty directory, which is exactly the
      // guarantee we want — revert may only remove directories its own files vacated. Swallowed
      // because "not empty" and "already gone" are both normal outcomes here, not errors.
      removeDirIfEmpty: (p) => { try { rmdirSync(p); } catch { /* not empty, or already gone */ } },
      journal: applyJournalDeps(),
    });
    // `downloadsDir` is resolved HERE, never taken from the renderer: it's where a
    // `<downloads>/…` artifactDest lands, and the renderer shouldn't get to pick that.
    const machineFacts = (installDir: string) => ({ installDir, downloadsDir: app.getPath('downloads') });
    // The ready managed job behind a scanned install. `install` already came from the signed-in owner's list; Steam, Heroic
    // and every other install have no job, so they get no launch-profile support and no prefix facts.
    const managedJobOf = (install: { store: string; appId: string; installDir: string }) =>
      (install.store === 'gog' ? gogJobJournal : install.store === 'epic' ? epicJobJournal : undefined)?.list().find(job =>
        job.state === 'ready' && !job.recovery && !!job.launch && job.identity.store === install.store
        && job.identity.gameId === install.appId && job.identity.installDir === install.installDir);
    const profileSupport = { knownRunner: (releaseId: string) => !!builtInRunnerRegistry.byReleaseId(releaseId) && !!runnerMetadata(releaseId) };
    /** With a journal key (apply, status) the key must have been scoped to this very installation. */
    const managedProfileDeps = (install: { store: string; appId: string; installDir: string }, journalKey?: string) => {
      const job = managedJobOf(install);
      if (!job || (journalKey !== undefined && installationOfKey(journalKey) !== job.id)) return {};
      return { profileSupport, profiles: launchProfileStore, installationId: job.id };
    };
    const installFacts = (install: { store: string; appId: string; installDir: string }) => {
      const launch = managedJobOf(install)?.launch;
      return { ...machineFacts(install.installDir),
        ...(launch?.kind === 'umu' ? { prefixUserDir: join(launch.prefixPath, 'drive_c', 'users', 'steamuser') } : {}) };
    };
    /** The installation id a managed journal key was scoped to (`<gameKey>:installation:<job id>`). */
    const installationOfKey = (journalKey: string) => /:installation:([0-9a-f-]{36})$/i.exec(journalKey)?.[1];
    // Only apply downloads (status never does — see recipeApplyStatus), each one bounded by
    // RECIPE_DOWNLOAD_TIMEOUT_MS so Play can never hang on a stalled CDN.
    const recipeFetch = createRecipeFetch((url, init) => fetch(url, init));
    const manifestCacheDeps = () => ({ userDataDir: app.getPath('userData'), fs: { existsSync, readFileSync, writeFileSync, mkdirSync } });
    const applyStatusDeps = (gameKey: string, install: { store: string; appId: string; installDir: string }): StatusDeps => ({
      ...applyPlanDeps(), ...managedProfileDeps(install, gameKey), gameKey, journal: applyJournalDeps(), facts: installFacts(install),
      readFileBytes: (p) => (existsSync(p) ? readFileSync(p) : null),
      sha256: (b) => createHash('sha256').update(b).digest('hex'),
      // Cache only. A miss is answered from the journal (see recipeApplyStatus), never by download.
      archiveManifest: async (change) => readArchiveManifestCache(change.artifact.sha256, change.targetPath, manifestCacheDeps()),
    });
    // After a successful apply, remember each archive's footprint by artifact SHA so status can still
    // judge it from disk once the journal record is gone (Revert) without downloading it again.
    const rememberArchiveFootprints = (recipeId: string, journalKey: string) => {
      try {
        const record = readJournal(applyJournalDeps()).find((r) => r.recipeId === recipeId && r.gameKey === journalKey);
        if (!record || record.recovery) return;
        for (const { change, outputs } of archiveFootprints(record))
          writeArchiveManifestCache(change.artifact.sha256, change.targetPath, outputs, manifestCacheDeps());
      } catch { /* A cache miss only makes a later status less certain. */ }
    };
    let modDownload: AbortController | null = null;
    let modLaunchMode: { width: number; height: number } | undefined;
    const modVideoRecord = (install: ModInstallation) => join(app.getPath('userData'), 'loadkit', 'mods', install.id, 'video-restore.json');
    const restoreModVideo = async (install: ModInstallation) => { await restoreVideoMode(modVideoRecord(install)); };
    const modLifetime = createModLifetime(join(app.getPath('userData'), 'loadkit', 'mods'), inspectGameActivity, undefined, restoreModVideo);
    // Read once at startup: what the helper left after the last Steam restart, until it has been shown.
    let startupSteamChangeResult = readSteamChangeResult(closedChangeContext()).catch(() => null);
    const steamChangeSetup = (steamRoot: string, allowRestart: boolean) => ({
      steamRoot, previousFile: join(app.getPath('userData'), 'loadkit', 'mods', 'steam-compat-previous.json'),
      queue: (changes: Parameters<typeof queueSteamChanges>[0]) => queueSteamChanges(changes, steamQueueContext(allowRestart)),
    });
    // The library list is read on every Games/Home read; the account is asked at most once in a few seconds, and again after any change.
    let modLibraryMemo: { token: string | null; at: number; value: Promise<string[]> } | undefined;
    const modLibraryMods = () => {
      const token = auth.getToken();
      if (!modLibraryMemo || modLibraryMemo.token !== token || Date.now() - modLibraryMemo.at > 5000) {
        const value = modLibrary.libraryMods();
        modLibraryMemo = { token, at: Date.now(), value };
        value.catch(() => { if (modLibraryMemo?.value === value) modLibraryMemo = undefined; });
      }
      return modLibraryMemo.value;
    };
    const mods = createModService({
      storage: join(app.getPath('userData'), 'loadkit', 'mods'),
      // The renderer is given saved, hash-checked copies only (inside the art cache the loadkit-art:// handler already serves), never a publisher's address.
      art: createModArt({
        cacheDir: artCacheDir(), toUrl: artUrlFor, warn: message => console.warn(`[loadkit] ${message}`),
        fetchBytes: async (url) => readBoundedImage(await fetchHttpsOnly(url, 15000)),
      }),
      library: {
        added: modId => {
          modLibraryMemo = undefined;
          void modLibrary.addModToLibrary(modId)
            .catch(e => warnModLibrary(`could not add ${modId} to the library: ${e instanceof Error ? e.message : String(e)}`))
            .finally(() => { modLibraryMemo = undefined; }); // a read made while the add was on its way must not outlive it
        },
        deviceChanged: () => modLibrary.reportDevice(() => mods.installedMods()),
        mods: modLibraryMods,
        // The row for this device is marked, so the page can offer Install on that row only.
        devices: async () => markThisDevice(await modLibrary.modDevices(), modLibraryDevice().id),
        setInLibrary: async (modId, on) => {
          modLibraryMemo = undefined;
          await (on ? modLibrary.addModToLibrary(modId) : modLibrary.removeModFromLibrary(modId));
          modLibraryMemo = undefined;
        },
      },
      catalog: modsCatalog,
      scan: () => discoverModInstallations(getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot())),
      route: (install, release) => {
        const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot());
        return process.platform === 'linux' && process.arch === 'x64' && root
          ? inspectSteamModRoute(install, release, {
              steamRoot: root, nativeSteamRoot: join(os.homedir(), '.steam/root'), launcherPath: '/usr/bin/steam',
              // Loadkit is usually started by Steam, so it sees the same extra custom-tool folders Steam does.
              systemCompatDirs: [...SYSTEM_COMPAT_DIRS, ...(process.env.STEAM_EXTRA_COMPAT_TOOLS_PATHS ?? '').split(':').filter(p => p.startsWith('/'))],
            })
          : inspectModRoute(install, release);
      },
      ...(process.platform === 'linux' && process.arch === 'x64' ? {
        setup: async (install: ModInstallation, release: ModRelease) => {
          const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot());
          const proton = root ? await chooseProton(release, root) : null;
          return root && proton ? inspectSteamSetup(install, proton, { steamRoot: root, restartBlocked: restartBlockedReason(steamQueueContext(false)) }) : undefined;
        },
        configureSteam: async (_install: ModInstallation, release: ModRelease, allowRestart: boolean) => {
          const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot());
          if (!root) throw new Error('Steam could not be found. Choose its folder.');
          const proton = await chooseProton(release, root);
          if (!proton) throw new Error('Half-Life uses a Steam compatibility tool Loadkit does not recognize. In Steam, choose an official Proton for Half-Life.');
          const done = await configureSteamProton(proton, steamChangeSetup(root, allowRestart));
          if (done.restarting) quitForSteamChange();
          return done;
        },
        restoresSteamSetting: async () => {
          const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot());
          return !!root && restoreNeedsSteamChange(steamChangeSetup(root, false));
        },
        restoreWouldRestartSteam: async () => {
          const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot());
          return !!root && (await steamClientRunning()) && !restartBlockedReason(steamQueueContext(false)) && restoreNeedsSteamChange(steamChangeSetup(root, false));
        },
        afterLastModRemoved: async (_install: ModInstallation, allowRestart: boolean, removedModId: string) => {
          const root = getSteamRoot(process.platform, process.env, os.homedir(), existsSync, selectedSteamRoot());
          if (!root) return;
          // The removed mod's tile goes in the same batch as Half-Life's setting: one Steam restart, one confirm.
          const done = await restoreSteamProton(steamChangeSetup(root, allowRestart), await removalChanges(removedModId, modTileContext()));
          if (done.restarting) quitForSteamChange();
          return done;
        },
      } : {}),
      ...(process.platform === 'linux' ? {
        steamTiles: {
          present: async () => new Set((await tilesPresent(modTileContext())).keys()),
          add: (release: ModRelease, allowRestart: boolean) => addModTile(release, modTileContext(), allowRestart),
          remove: (modId: string, allowRestart: boolean) => removeModTile(modId, modTileContext(), allowRestart),
          removalRestartsSteam: async (modId: string) =>
            (await steamClientRunning()) && !restartBlockedReason(steamQueueContext(false)) && (await tilesPresent(modTileContext())).has(modId),
        },
      } : {}),
      steamChange: {
        result: () => startupSteamChangeResult,
        dismiss: async () => { startupSteamChangeResult = Promise.resolve(null); await dismissSteamChangeResult(closedChangeContext()).catch(() => undefined); },
      },
      activity: modLifetime.inspect,
      processActivity: inspectGameActivity,
      beforeLaunch: async (install, route, release) => {
        // One mode per launch: the remembered `applied` must equal what -w/-h actually passes.
        const plan = displayPlan(release, route.kind, await primaryDisplayMode());
        modLaunchMode = plan.mode;
        if (plan.mode && plan.restore && route.kind === 'steam-proton') await rememberVideoMode(modVideoRecord(install), route.observed.prefix, plan.mode);
      },
      afterExit: restoreModVideo,
      launch: async (install, route, release) => {
        if (route.kind === 'steam-proton') await steamHandoff.gameLaunching();
        const result = await launchQualifiedMod(install, route, { platform: process.platform, spawn, display: modLaunchMode, root: release.root, launchArgs: release.launchArgs });
        if (route.kind === 'steam-proton' && !result.ok) steamHandoff.launchFailed();
        if (result.ok) recordGamePlayed(gameRecentsPath(), 'steam:70', new Date().toISOString());
        return result;
      },
      markLaunch: process.platform === 'darwin' ? undefined : modLifetime.markLaunch,
      cancelLaunch: modLifetime.cancelLaunch,
      otherOwned: install => legacyModOwnership(join(app.getPath('userData'), 'loadkit', 'apply-journal.json'), install),
      openSource: url => shell.openExternal(url), // gated by gateModsExternal below
      chooseSteamRoot: async () => {
        const result = await dialog.showOpenDialog({ title: 'Choose your Steam folder', properties: ['openDirectory'] });
        if (result.canceled || !result.filePaths[0]) return false;
        const root = await validateSteamRoot(result.filePaths[0]);
        await atomicBytes(join(app.getPath('userData'), 'loadkit', 'steam-root.json'), Buffer.from(JSON.stringify({ root })));
        return true;
      },
      downloadArchive: async (release) => {
        if (modDownload) throw new Error('A download is already running.');
        const controller = new AbortController();
        modDownload = controller;
        try {
          const file = await downloadModArchive(release, join(app.getPath('userData'), 'loadkit', 'mod-downloads'), { signal: controller.signal });
          try {
            return await stageModArchive(file, join(app.getPath('userData'), 'loadkit', 'mod-imports'), release, controller.signal,
              app.isPackaged ? join(process.resourcesPath, 'archive-reader') : undefined);
          } finally { await rm(file, { force: true }); }
        } finally { modDownload = null; }
      },
      cancelDownload: () => modDownload?.abort(),
      pickArchive: async (release) => {
        const result = await dialog.showOpenDialog({ title: `Choose your ${release.title} archive`, properties: ['openFile'], filters: [{ name: `${release.title} archive`, extensions: [release.archive.format] }] });
        if (result.canceled || !result.filePaths[0]) return null;
        return stageModArchive(result.filePaths[0], join(app.getPath('userData'), 'loadkit', 'mod-imports'), release, undefined,
          app.isPackaged ? join(process.resourcesPath, 'archive-reader') : undefined);
      },
    });
    // Play (the button, a Steam tile's request): the lock is asked before the mods service does anything, video mode included.
    registerModsIpc(ipcMain, gateModsExternal(gateModsLaunch(mods, launchBlocked), launchBlocked), id => loadkitWindows.has(id), playRequests);
    const withRecipeMutation: typeof managedAccess.withMutation = (key, operation) => key === 'steam:70'
      ? mods.withGameMutation(() => operation()) : managedAccess.withMutation(key, operation);
    const qualifiedRecipes = createQualifiedRecipeService({
      runtimeFacts: managedAccess.runtimeFacts, withMutation: withRecipeMutation, journalKey: managedAccess.journalKey,
      isManaged: install => install.managed === true,
      installed: async () => recipeInstalls(),
      alreadyApplied: async (recipe, install, gameKey) => (await recipeApplyStatus(recipe, applyStatusDeps(gameKey, install))).applied,
      games: loadGames,
      // Signed mode refuses a NEW apply while the catalog's revocation policy is out of date: a
      // recipe withdrawn since the last refresh must not be applied. One refresh is attempted first.
      applyBlocked: signedCatalog ? async () => {
        try {
          let view = await signedCatalog.read();
          if (view.status.source === 'signed-cache' && !view.status.policyFresh) view = await signedCatalog.refresh();
          return applyBlockedReason(view.status);
        } catch { return applyBlockedReason(null); }
      } : undefined,
      environment: () => ({ os: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', arch: process.arch,
        deviceClass: detectDeviceClass(process.platform, process.env, os.cpus(), readDmiProductName()) }),
      fingerprint: (install, file) => fingerprintExecutable(install.installDir, file),
      plan: (recipe, install) => planRecipe(recipe, installFacts(install), { ...applyPlanDeps(), ...('profileSupport' in managedProfileDeps(install) ? { profileSupport } : {}) }),
      status: (recipe, install, gameKey) => recipeApplyStatus(recipe, applyStatusDeps(gameKey, install)),
      hasRevertRecord: (recipeId, gameKey) => hasRevertRecord(applyJournalDeps(), recipeId, gameKey),
      hasJournalRecord: (recipeId, gameKey) => hasJournalRecord(applyJournalDeps(), recipeId, gameKey),
      apply: async (recipe, install, gameKey, context, { automatic }) => {
        const deps = applyEngineDeps(gameKey);
        const result = await applyRecipe(recipe, installFacts(install), { ...deps, ...managedProfileDeps(install, gameKey), authority: context, automatic,
          removeDirIfEmpty: p => {
            try { rmdirSync(p); } catch (error) {
              if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
            }
          },
        });
        if (result.ok) {
          rememberArchiveFootprints(recipe.id, gameKey); invalidateGameStatuses();
          recordActivity({ kind: 'fix-applied', gameKey: scopedKeyBase(gameKey), title: gameTitle(gameKey), detail: recipe.title, recipeId: recipe.id });
        }
        return result;
      },
    });
    ipcMain.handle('loadkit:planRecipeApply', (event, input) => { guardGameRequest(event); return qualifiedRecipes.plan(input); });
    // Content health: with the user's telemetry consent only, remember how a signed-catalog recipe
    // apply/revert went. Never throws and never delays the result; see telemetry/outcomes.ts.
    const recordRecipeOutcome = async (check: 'apply' | 'revert', recipeId: unknown, gameKey: unknown, result: { ok: boolean; reason?: string }) => {
      try {
        // A draft is not a catalog recipe: its name and results stay on this device.
        if (!signedCatalog || !telemetry.isReporting() || typeof recipeId !== 'string' || recipeId.startsWith(DRAFT_PREFIX) || typeof gameKey !== 'string') return;
        const releaseVersion = (await signedCatalog.status())?.version;
        if (typeof releaseVersion !== 'number') return;
        let runtime: { runner?: string; runnerVersion?: string } | null = null;
        try {
          const install = (await recipeInstalls()).find(g => `${g.store}:${g.appId}` === gameKey);
          runtime = install ? await managedAccess.runtimeFacts(install) : null;
        } catch { /* runner info is optional */ }
        const item = buildOutcome({ check, result, recipeId, gameKey, releaseVersion, runtime, errorCodeFor: outcomeErrorCode });
        if (item) telemetry.recordOutcome(item);
      } catch { /* Reporting must never affect an apply or revert. */ }
    };
    ipcMain.handle('loadkit:applyRecipe', (event, input) => {
      guardGameRequest(event);
      return gateApplyRecipe(launchBlocked, input, async () => {
        const result = await qualifiedRecipes.apply(input);
        void recordRecipeOutcome('apply', input?.recipe?.id, input?.gameKey, result);
        return result;
      });
    });
    ipcMain.handle('loadkit:recipeDrafts:send', (event, recipeId: unknown) => { guardGameRequest(event); return recipeDrafts.send(recipeId); });
    ipcMain.handle('loadkit:listRecipeRecovery', (event, gameKey: string) => {
      guardGameRequest(event);
      return listRecipeRecovery(gameKey, {
        installed: async () => recipeInstalls(),
        withAccess: managedAccess.withMutation,
        records: () => {
          const path = join(app.getPath('userData'), 'loadkit', 'apply-journal.json');
          try { return JSON.parse(readFileSync(path, 'utf8')); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw new Error('Saved recipe history could not be read.'); }
        },
      });
    });
    ipcMain.handle('loadkit:revertRecipe', async (event, recipeId: string, gameKey: string) => {
      guardGameRequest(event);
      try { return await withRecipeMutation(gameKey, async context => {
        await context?.beforeWrite(); context?.assertCurrent();
        // No result was returned if withMutation, the access check or revertRecipe itself threw, so nothing is recorded; only a returned result is.
        const result = await revertRecipe(recipeId, applyRevertDeps(context?.journalKey ?? gameKey, context ? installationOfKey(context.journalKey) : undefined));
        void recordRecipeOutcome('revert', recipeId, gameKey, result);
        if (result.ok) {
          invalidateGameStatuses();
          const recipeTitle = await loadGames().then(games => games.flatMap(game => game.recipes).find(r => r.id === recipeId)?.title, () => undefined);
          recordActivity({ kind: 'fix-reverted', gameKey: scopedKeyBase(gameKey), title: gameTitle(gameKey), recipeId, ...(recipeTitle ? { detail: recipeTitle } : {}) });
        }
        return result;
      }); }
      catch (error) { return { ok: false, reason: error instanceof Error && error.message === LEGACY_RECIPE_RECOVERY_MESSAGE
        ? LEGACY_RECIPE_RECOVERY_MESSAGE : 'The installation could not be confirmed for recovery. Refresh your account and game folder.' }; }
    });
    ipcMain.handle('loadkit:recipeApplyStatus', (event, input) => { guardGameRequest(event); return qualifiedRecipes.status(input); });

    ipcMain.handle('loadkit:isAddedToSteam', (_e, entry) => buildSteamService().isAdded(entry));
    ipcMain.handle('loadkit:addToSteam', (_e, entry) => gateAddToSteam(launchBlocked, entry, async () => buildSteamService().addToSteam(entry)));
    ipcMain.handle('loadkit:removeFromSteam', (_e, entry) => gateRemoveFromSteam(launchBlocked, entry, async () => buildSteamService().removeFromSteam(entry)));
    ipcMain.handle('loadkit:launchExternal', (_e, entry) => gateLaunchExternal(launchBlocked, entry, () => launchExternal(entry, process.platform, spawn)));
    ipcMain.handle('loadkit:installChrome', () => gateInstallChrome(launchBlocked, () => installChromeFlatpak((c, a) => spawnSync(c, a))));
    ipcMain.handle('loadkit:isInstalled', (_e, entry) => buildInstaller(() => {}).isInstalled(entry));
    ipcMain.handle('loadkit:installApp', (e, entry) =>
      gateInstallApp(launchBlocked, 'install', entry, async () => buildInstaller((p) => e.sender.send('loadkit:installProgress', p)).install(entry))
    );
    ipcMain.handle('loadkit:uninstallApp', (_e, entry) => gateRemoveApp(launchBlocked, entry, () => buildInstaller(() => {}).uninstall(entry).then(() => undefined)));
    ipcMain.handle('loadkit:updateApp', (e, entry) =>
      gateInstallApp(launchBlocked, 'update', entry, async () => buildInstaller((p) => e.sender.send('loadkit:installProgress', p)).update(entry))
    );
    ipcMain.handle('loadkit:launchApp', (_e, entry) => gateLaunchApp(launchBlocked, entry, () => { buildInstaller(() => {}).launch(entry); }));
    // Who is signed in may have changed (sign-in, sign-up, startup, sign-out): settle pins and mods, and tell the account what this device has installed.
    const accountSessionChanged = () => {
      pinnedGames.sessionChanged().catch(() => {});
      modLibrary.sessionChanged().catch(e => warnModLibrary(`mod library sync failed: ${e instanceof Error ? e.message : String(e)}`));
      if (auth.getToken()) modLibrary.reportDevice(() => mods.installedMods());
    };
    ipcMain.handle('loadkit:signIn', (_e, email: string, password: string) => { steamAccount.clear(); gogAccount.clear(); epicAccount.clear(); return auth.signIn(email, password).then(r => { if (r.ok) { accountSessionChanged(); } return r; }); });
    ipcMain.handle('loadkit:signUp', (_e, email: string, password: string, name?: string) => { steamAccount.clear(); gogAccount.clear(); epicAccount.clear(); return auth.signUp(email, password, name).then(r => { if (r.ok) { accountSessionChanged(); } return r; }); });
    ipcMain.handle('loadkit:startDeviceLogin', () => auth.startDeviceLogin());
    ipcMain.handle('loadkit:pollDeviceLogin', async () => {
      const res = await auth.pollDeviceLogin();
      // Same account reset a password sign-in does — a different user may now be signed in.
      if (res.status === 'approved') { steamAccount.clear(); gogAccount.clear(); epicAccount.clear(); accountSessionChanged(); }
      return res;
    });
    ipcMain.handle('loadkit:cancelDeviceLogin', () => { auth.cancelDeviceLogin(); });
    ipcMain.handle('loadkit:signOut', async () => { steamAccount.clear(); try { gogAccount.clear(); } finally { try { epicAccount.clear(); } finally { await modLibrary.forgetDevice().catch(e => warnModLibrary(`sign-out device removal failed: ${e instanceof Error ? e.message : String(e)}`)); await auth.signOut(); accountSessionChanged(); } } });
    ipcMain.handle('loadkit:openAccountPage', () => gateOpenPage(launchBlocked, 'accountPage', () => shell.openExternal(auth.accountUrl())).then(() => undefined));
    ipcMain.handle('loadkit:getSession', async () => {
      const previousToken = auth.getToken();
      const session = await auth.getSession();
      if (previousToken && !auth.getToken()) { steamAccount.clear(); gogAccount.clear(); epicAccount.clear(); accountSessionChanged(); }
      return session;
    });
    for (const method of ['get', 'set'] as const) {
      ipcMain.handle(`loadkit:accountSync:${method}`, (event, ...args: unknown[]) => {
        if (!loadkitWindows.has(event.sender.id) || event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted sync request.');
        if (method === 'get' && args.length === 0) return accountSync.get();
        if (method === 'set' && args.length === 2 && (args[0] === 'steam' || args[0] === 'gog' || args[0] === 'epic') && typeof args[1] === 'boolean') return accountSync.set(args[0], args[1]);
        throw new Error('Invalid sync request.');
      });
    }
    ipcMain.handle('loadkit:steam:getLibrary', () => steamAccount.getLibrary());
    ipcMain.handle('loadkit:steam:startLink', (_e, openBrowser: boolean) => gateSteamStartLink(launchBlocked, openBrowser, (open) => steamAccount.startLink(open)));
    ipcMain.handle('loadkit:steam:getLink', (_e, id: string) => steamAccount.getLink(id));
    ipcMain.handle('loadkit:steam:confirmLink', (_e, id: string, replace: boolean) => steamAccount.confirmLink(id, replace));
    ipcMain.handle('loadkit:steam:cancelLink', (_e, id: string) => steamAccount.cancelLink(id));
    ipcMain.handle('loadkit:steam:refresh', () => steamAccount.refresh());
    ipcMain.handle('loadkit:steam:disconnect', () => steamAccount.disconnect());
    ipcMain.handle('loadkit:steam:install', (_e, appId: string) => gateSteamInstall(launchBlocked, appId, () => steamAccount.install(appId)));
    ipcMain.handle('loadkit:getLibrary', () => library.getLibrary());
    ipcMain.handle('loadkit:toggleFavorite', (_e, slug: string, on: boolean) => library.toggleFavorite(slug, on));
    ipcMain.handle('loadkit:recordLaunch', (_e, slug: string) => library.recordLaunch(slug));
    // Best-effort: drain any queued writes from a previous offline session at startup.
    void library.flushQueue().then(() => accountSessionChanged()).catch(() => {});
    // Retry offline writes during the session too (getLibrary also retries after each successful fetch).
    setInterval(() => { void library.flushQueue(); modLibrary.flushQueue().catch(e => warnModLibrary(`mod library flush failed: ${e instanceof Error ? e.message : String(e)}`)); }, 60_000).unref();
    ipcMain.handle('loadkit:getPinnedGames', () => pinnedGames.list());
    ipcMain.handle('loadkit:setGamePinned', (_e, gameKey: unknown, on: unknown) => {
      if (typeof gameKey !== 'string' || gameKey.length === 0 || gameKey.length > 200 || typeof on !== 'boolean') throw new Error('Invalid pin request.');
      return pinnedGames.set(gameKey, on);
    });
    const benchmark = buildBenchmarkService();
    // A hard-killed benchmark can leave limiter overrides (e.g. dxvk.conf) in a game's folder;
    // put them back before anything else benchmark-related. See bench/limiter-restore.ts. It skips
    // itself while a detached run is still alive, and check/start await it so an early Press Play
    // can't race it. Never rejects, and never hangs those handlers forever either: the
    // `rigbench limiters restore` child is bounded by LIMITER_RESTORE_TIMEOUT_MS (limiterRestoreDeps'
    // `run`), so a wedged restore reads as a failed one and check/start proceed regardless.
    const limiterRestoreDone = restoreLeftoverLimiters(limiterRestoreDeps());
    ipcMain.handle('loadkit:benchmark:getTarget', (_e, gameSlug: string) => benchmark.getTarget(gameSlug));
    const readBenchResults = (gameSlug: string) => readResultsForGame(gameSlug, {
      loadTargets: () => loadBenchmarkTargetsStatus(),
      knownRecipe: (slug) => readRecipeIndex(recipeIndexPath())[slug],
      remember: (slug, recipeId) => rememberRecipe(recipeIndexPath(), slug, recipeId),
      bundlesDir: evidencePaths(benchRootDir(), 'measured').bundlesDir,
    });
    ipcMain.handle('loadkit:benchmark:start', (_e, gameSlug: string, gameName?: unknown) => gateBenchmarkStart(launchBlocked, gameSlug, async () => {
      await limiterRestoreDone;
      // Remember which recipe this game's bundles will be filed under, so its results stay
      // readable offline (bench/recipe-index.ts). Best-effort; never blocks the run.
      const target = await benchmark.getTarget(gameSlug).catch(() => null);
      if (target) rememberRecipe(recipeIndexPath(), gameSlug, target.rigbenchRecipeId);
      const run = benchmark.start(gameSlug);
      // A run destroys the window that asked, so its answer goes to the one recreated after it
      // (bench/reveal.ts). The name is display-only; a missing one falls back to the slug.
      const benchmarkTitle = typeof gameName === 'string' && gameName ? gameName : gameSlug;
      benchmarkReveal.track(gameSlug, benchmarkTitle, run);
      // The history line for a run that actually ran. Its key is the benchmark slug: a target is not always a library game.
      void run.then(async r => {
        if (r.status !== 'ran') return;
        const results = r.outcome.kind === 'success' ? await readBenchResults(gameSlug).catch(() => null) : null;
        recordActivity({ kind: 'benchmark', gameKey: gameSlug, title: benchmarkTitle, detail: benchmarkActivityDetail(r.outcome.kind, results) });
      }).catch(() => { /* the start() caller sees a rejection; a failed history line costs nothing else */ });
      return run;
    }));
    ipcMain.handle('loadkit:benchmark:check', async (_e, gameSlug: string) => {
      await limiterRestoreDone;
      return benchmark.check(gameSlug);
    });
    ipcMain.handle('loadkit:benchmark:takeReveal', () => benchmarkReveal.take());
    ipcMain.handle('loadkit:benchmark:reattach', (_e, gameSlug: string) => benchmark.reattach(gameSlug));
    // Final review, Critical 2: the "Run again" affordance's counterpart. This is what finally
    // makes writeLastResultFile's `result === null` branch (above) live code rather than a dead
    // one — nothing in the app had ever cleared the mailbox, which is exactly why a served result
    // was permanent.
    ipcMain.handle('loadkit:benchmark:dismissResult', (_e, gameSlug: string) => benchmark.dismissResult(gameSlug));
    // The "On this rig" readout: this machine's own sealed bundles for the game's recipe, read
    // from the measured-evidence directory rigbench was pointed at (never the warm-up one, whose
    // passes are thrown away by design). Never rejects: a failure reads as 'unavailable', which
    // the UI shows as "couldn't check", never as "no result" or "can't benchmark".
    ipcMain.handle('loadkit:benchmark:results', async (_e, gameSlug: string) => {
      try {
        return await readBenchResults(gameSlug);
      } catch (err) {
        console.warn('[loadkit] reading benchmark results failed:', err);
        return { status: 'unavailable' };
      }
    });
    createWindow();
    // Diagnostics. Inert unless a device token is present, so a non-operator install
    // never constructs a request. Wrapped, matching the updater block below: "nothing here
    // may throw" is not something a comment can enforce, and a future change to any of the
    // diagnostics/*.ts modules (Tasks 1-3) must not land straight in whenReady() and take
    // createEvdevGamepadReader below down with it. Falls back to a no-op logger/flush so every
    // diagnostics.log call site and the updater's logger attachment stay safe without needing
    // to check for undefined.
    const diagIdPath = join(app.getPath('userData'), 'device-id.json');
    // The token comes from the environment OR this file, because the device this exists for is a
    // Steam Machine in Game Mode: no terminal, launched from a Steam shortcut, and Steam Cloud
    // overwrites launch options. `scp`ing one file is the only route an operator actually has.
    // See resolveDiagnosticsToken - every failure to read it means "no token", i.e. inert.
    const diagTokenPath = join(app.getPath('userData'), 'diagnostics-token');
    let diagnostics: Diagnostics = {
      log: { debug() {}, info() {}, warn() {}, error() {} },
      flush: () => Promise.resolve(),
    };
    try {
      diagnostics = initDiagnostics({
        token: resolveDiagnosticsToken({
          env: process.env.LOADKIT_DIAGNOSTICS_TOKEN,
          readTokenFile: () => (existsSync(diagTokenPath) ? readFileSync(diagTokenPath, 'utf8') : null),
        }),
        endpoint: 'https://api.getloadkit.com/api/v1/diagnostics',
        appVersion: app.getVersion(),
        platform: process.platform,
        readDeviceId: () => {
          try {
            if (!existsSync(diagIdPath)) return null;
            const parsed: unknown = JSON.parse(readFileSync(diagIdPath, 'utf8'));
            const id = (parsed as { id?: unknown }).id;
            return typeof id === 'string' ? id : null;
          } catch {
            return null;
          }
        },
        writeDeviceId: (id) => { writeFileSync(diagIdPath, JSON.stringify({ id })); },
        onFlushTimer: (fn, ms) => { setInterval(fn, ms).unref?.(); },
        sink: (entry) => developerLogSink.write(entry),
      });
    } catch (err) {
      console.warn('[loadkit] diagnostics init failed', err);
    }
    app.on('before-quit', () => { void diagnostics.flush(); });
    // The on-device controller test suite's channel; nothing opens unless the flag file exists (see
    // test-channel/index.ts). Created before the updater, which it switches off.
    const testChannelSocket = testChannelSocketPath(testChannelRuntimeDir(process.env, process.getuid?.() ?? 0));
    const testChannel = createTestChannel({
      flagPath: join(app.getPath('userData'), TEST_CHANNEL_FLAG),
      socketPath: testChannelSocket,
      version: app.getVersion(),
      log: (m) => diagnostics.log.warn('testChannel', { message: m }),
    });
    testChannelEmit = testChannel.emit;
    ipcMain.handle('loadkit:testChannelEnabled', () => testChannel.enabled);
    // The renderer sends these without awaiting (a handle, not an `on`, because every renderer IPC goes through
    // the guarded adapter). Main stamps the time; only the three event types the renderer owns get through.
    ipcMain.handle('loadkit:testChannelEvent', (_e, e: unknown) => {
      if (!testChannel.enabled) return;
      const t = (e as { t?: unknown } | null)?.t;
      if (t === 'nav' || t === 'press' || t === 'frame') testChannel.emit(e as RendererTestChannelEvent);
    });
    if (testChannel.enabled) {
      diagnostics.log.info('testChannel.open', { path: testChannelSocket });
      console.warn(`[loadkit] test channel open at ${testChannelSocket}`);
    }
    app.on('before-quit', () => { void testChannel.close(); });
    // Telemetry (opt-in usage reporting, LOAD telemetry Tasks 1-9). Wrapped exactly like
    // diagnostics above: a throw building the schedule/reporter must not take the gamepad reader
    // (further down whenReady) down with it. Falls back to a no-op handle — decided:true,
    // enabled:false so a broken init reads as "opted out", never as "undecided" (which would keep
    // reprompting) nor as silently on.
    let telemetry: TelemetryHandle = {
      getState: () => ({ decided: true, enabled: false, installId: '' }),
      // decide/setEnabled/resetInstallId THROW: they're consent writes, and a no-op here would
      // report ok:false to nobody while quietly failing to record consent. Throwing makes
      // registerTelemetryIpc's attempt() answer { ok: false, error }, so Settings shows the
      // failure instead of claiming success it did not deliver.
      decide() { throw new Error('telemetry unavailable'); },
      setEnabled() { throw new Error('telemetry unavailable'); },
      resetInstallId() { throw new Error('telemetry unavailable'); },
      start() {}, onQuit() {}, recordUpdate() {}, recordOutcome() {}, isReporting: () => false,
    };
    try {
      const telemetryPlatform = detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay(), readDmiProductName());
      const telemetryOverride = readPresentationOverride(app.getPath('userData'));
      telemetry = initTelemetry({
        userData: app.getPath('userData'),
        appVersion: app.getVersion(),
        platform: process.platform,
        deviceClass: telemetryPlatform.deviceClass,
        fullscreen: resolveWindowMode({ env: process.env, platform: telemetryPlatform, override: telemetryOverride }).fullscreen,
        locale: app.getLocale(),
        sessionId: randomUUID(),
        log: (m) => diagnostics.log.warn('telemetry', { message: m }),
      });
    } catch (err) {
      console.warn('[loadkit] telemetry init failed', err);
    }
    registerTelemetryIpc(ipcMain, telemetry);
    telemetry.start();
    app.on('before-quit', () => telemetry.onQuit());
    // Tip submission (LOAD user-submissions Task 10): the game details screen's "Know a fix?"
    // form. The reporter does the actual POST; `context()` below reuses the SAME inputs the
    // heartbeat above already assembles (appVersion, process.platform, deviceClass via
    // detectPlatform, fullscreen via resolveWindowMode) for the four fields telemetry already
    // tracks. Unlike telemetry's one-time snapshot at boot, this is recomputed on EVERY call
    // rather than cached: a tip can be written any time in a long session, and the presentation
    // override (Settings) can change mid-session - a stale `presentation` would make the panel's
    // own disclosure block lie about what it is about to send.
    //
    // `launcher` is PER-GAME: which store the game the tip is about was discovered under. Only
    // the renderer knows that (it holds the LibraryGame), so it passes `entry.installed.store`
    // and ipc.ts validates it against the closed LAUNCHERS set before it arrives here. It is
    // deliberately NOT how Loadkit itself was started: an earlier version wired
    // `steamForceInputPlanValue` here, which is machine-scoped, so every Windows/macOS tip
    // recorded 'desktop' (not a launcher at all) and a Linux tip about an Epic game recorded
    // 'steam'. Both pass the catalog's SLUG_RE, so nothing would ever have rejected them.
    const submissionReporter = createTipReporter({
      endpoint: SUBMISSION_ENDPOINT,
      fetchImpl: fetch,
      log: (m) => diagnostics.log.warn('submission', { message: m }),
    });
    registerSubmissionIpc({
      ipcMain,
      context: (launcher): TipContext | null => {
        try {
          const p = detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay(), readDmiProductName());
          const override = readPresentationOverride(app.getPath('userData'));
          return buildTipContext({
            appVersion: app.getVersion(),
            platform: process.platform,
            deviceClass: p.deviceClass,
            launcher: launcher ?? 'unknown',
            fullscreen: resolveWindowMode({ env: process.env, platform: p, override }).fullscreen,
          });
        } catch (err) {
          console.warn('[loadkit] submission context failed', err);
          return null;
        }
      },
      reporter: submissionReporter,
    });
    // Auto-update. Inert unless packaged (electron-updater's isUpdaterActive(); on Linux it
    // also needs the APPIMAGE env var), so `pnpm dev` needs no guard. macOS applies updates
    // only when this .app is Developer ID signed by Loadkit's team (see macSigned).
    //
    // Wrapped, because "nothing here may throw" is not something a comment can enforce and
    // this is NOT a hypothetical: `electronUpdater.autoUpdater` is a lazy getter that
    // constructs the platform updater on first access, and AppUpdater's constructor throws
    // ERR_UPDATER_INVALID_VERSION on a non-semver app.getVersion(). A synchronous throw here
    // would abort the REST of this whenReady callback - including createEvdevGamepadReader
    // below - so on a Steam Machine a broken updater would take the controller down with it.
    // Losing updates is bad; losing the only input device is far worse.
    const lastVersionPath = join(app.getPath('userData'), 'last-version.json');
    let updater: UpdaterHandle | undefined;
    // Set once the snapshot handler is registered; called from the updater's emit so the file
    // never sits stale on the field a broken updater is diagnosed from.
    // This must stay `let`, declared HERE and assigned far below (search `onUpdateStatusChange =`).
    // The updater's `emit` callback reads it from inside the try block below, and initUpdater can
    // fire emit SYNCHRONOUSLY — before that assignment runs. The `?.()` at the call site is what
    // makes that early emit a no-op. Collapsing this into a `const` at the assignment site would
    // put the call in the temporal dead zone and turn the benign no-op into a ReferenceError
    // inside the updater, so prefer-const is wrong here rather than merely unhelpful.
    // eslint-disable-next-line prefer-const
    let onUpdateStatusChange: (() => void) | undefined;
    let lastRendererPayload: unknown;
    try {
      // The diagnostics adapter is passed IN rather than assigned here: initUpdater attaches it
      // as its own first statement, before the checkForUpdates() that logs "Checking for update"
      // synchronously (see that function's comment). Assigning it from out here worked, but only
      // as long as nobody moved the line - a dependency cannot be moved to the wrong side of the
      // call at all.
      // How "Restart to update" comes back, decided once here (steam/relaunch-target.ts).
      const updateRelaunch = currentRelaunchTarget();
      updater = testChannel.enabled ? undefined : initUpdater({
        autoUpdater: electronUpdater.autoUpdater,
        logger: updaterLogger(diagnostics.log),
        platform: process.platform,
        macSigned: process.platform === 'darwin' && app.isPackaged && (() => {
          // `codesign -dvv` only reads the signature blob (fast) and reports on stderr. It must be
          // -dvv: plain -dv omits the Authority lines isLoadkitSignedMacApp needs.
          const r = spawnSync('codesign', ['-dvv', join(process.execPath, '..', '..', '..')], { encoding: 'utf8', timeout: 5000 });
          return r.status === 0 && isLoadkitSignedMacApp(`${r.stdout ?? ''}${r.stderr ?? ''}`);
        })(),
        feedUrl: process.env.LOADKIT_UPDATE_FEED_URL,
        beta: featureFlags.betaOptIn,
        currentVersion: app.getVersion(),
        now: () => new Date().toISOString(),
        readLastSeen: () => {
          try {
            if (!existsSync(lastVersionPath)) return null;
            const parsed: unknown = JSON.parse(readFileSync(lastVersionPath, 'utf8'));
            const v = (parsed as { version?: unknown }).version;
            return typeof v === 'string' ? v : null;
          } catch {
            return null;
          }
        },
        writeLastSeen: (version) => {
          try {
            writeFileSync(lastVersionPath, JSON.stringify({ version }));
          } catch {
            /* ignore - a lost marker only costs us the "Updated to X" note */
          }
        },
        emit: (status) => {
          for (const w of BrowserWindow.getAllWindows()) w.webContents.send('loadkit:updateStatus', status);
          // Keep the diagnostics snapshot honest about update state — see onUpdateStatusChange.
          onUpdateStatusChange?.();
        },
        log: (message, err) => {
          console.warn(message, err);
          diagnostics.log.error('update.failed', { message, err: String(err) });
        },
        recordUpdate: (e) => telemetry.recordUpdate(e),
        // "Restart to update" relaunches through Steam when Steam launched us — see
        // src/main/steam/relaunch.ts for why a self-relaunch is wrong in Game Mode.
        // (A Loadkit started from a mod's tile comes back through its own tile, or directly: steam/relaunch-target.ts.)
        steamAppId: updateRelaunch.steamAppId,
        scheduleSteamRelaunch: (appId) => scheduleSteamRelaunch(appId, { log: (m) => updateLog(m) }),
        beforeSelfRelaunch: () => adoptRelaunchEnv(process.env, updateRelaunch),
      });
      if (testChannel.enabled) {
        diagnostics.log.info('updater.off', { reason: 'test channel' });
        console.warn('[loadkit] updater off: test channel');
      }
    } catch (err) {
      console.warn('[loadkit] updater init failed', err);
    }
    // Tolerates an absent updater: the renderer's header asks for status unconditionally,
    // and an idle status is the honest answer when the updater never came up.
    ipcMain.handle('loadkit:getUpdateStatus', () => updater?.getStatus() ?? { kind: 'idle' });
    // A persistent, human-readable record of the update→quit→relaunch sequence, written to a
    // file because the app's console never reaches journald in Game Mode — three releases were
    // spent inferring this path from process timing alone. Read it off a device with
    // `cat ~/.config/@novalite/loadkit-desktop/update-debug.log`. Never throws.
    const updateDebugLogPath = join(app.getPath('userData'), 'update-debug.log');
    const updateLog = (msg: string): void => {
      const line = `${new Date().toISOString()} ${msg}`;
      try { appendFileSync(updateDebugLogPath, `${line}\n`); } catch { /* logging must never break a quit */ }
      developerLogSink.write({ source: 'updateLog', message: msg });
      console.warn(msg);
    };
    // Steam Input release that does NOT depend on a graceful exit (see
    // src/main/steam/input-release-watcher.ts): a watcher outside this process fires
    // forceinputappid/0 once our pid is gone. Without it, a Loadkit that died without reaching
    // before-quit (SIGBUS, 2026-09-24) left Steam pinned to our dead app id and the pad dead in
    // Steam's own UI until a reboot. Same gate as the force itself.
    if (steamForceInputPlanValue) {
      const armed = armSteamInputReleaseWatcher({ log: updateLog });
      updateLog(`[loadkit] steam input release watcher armed: ${String(armed)}`);
    }
    // Never throws across IPC: an absent updater is "nothing to install", not an error.
    // Both quit paths below arm the exit watchdog (src/main/exit-watchdog.ts): on the Steam
    // Machine the main process sat in Chromium's shutdown indefinitely after a quit (the evdev
    // reader's blocking read, gone since 2026-10-25 — see exit-watchdog.ts), so the watchdog force-ends it.
    const exitWatchdog = (reason: string) =>
      armExitWatchdog(reason, {
        appExit: (code) => app.exit(code),
        hardKill: () => { try { process.kill(process.pid, 'SIGKILL'); } catch { /* already gone */ } },
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        log: updateLog,
      });
    // EVERY quit gets the deadline, not just the two IPC handlers below. `before-quit` is the one
    // event `app.quit()` always emits, whoever called it — the Settings button, the update restart,
    // `window-all-closed`, or Steam ending the session. Arming it only inside the IPC handlers
    // (and, worse, on the line AFTER `app.quit()`) left every other path uncovered: measured on the
    // Steam Machine 2026-09-08, a Quit left the process alive with no window and update-debug.log
    // was never even created, because the arming line never ran. Nothing in this app calls
    // `preventDefault()` on before-quit, so a quit that reaches here is always going through.
    // Steam Input release on quit (see releaseSteamInputBeforeExit in src/main/steam/force-input.ts):
    // give the controller back to Steam's own UI while our window is still up, blocking until
    // `steam -ifrunning` has handed the release over. Windows close only after before-quit returns;
    // a release that reaches Steam after that leaves the pad dead in Steam's UI until Guide is
    // pressed. Prepended so it runs before every other before-quit listener (a throw in one of them
    // must not skip it) and before the exit killer below starts its clock. Worst case this adds the
    // release cap (4 s) to a quit. The arbiter stops first so no focus check in flight can pin after
    // the release. Same gate as the startup/focus fires. A death that skips before-quit is covered by
    // the external release watcher armed above; a window closed before quit (desktop, benchmark
    // window-all-closed) is not covered here.
    let steamInputReleasedForExit = false;
    app.prependListener('before-quit', () => {
      if (!steamForceInputPlanValue || steamInputReleasedForExit) return;
      steamInputReleasedForExit = true;
      steamHandoff.exiting();
      // Steam's keyboard must not outlive our window (see STEAM_KEYBOARD_CLOSE_URL). The pipe can't block a quit.
      if (steamInputModule()) { try { writeSteamPipe(STEAM_KEYBOARD_CLOSE_URL); } catch { /* the watcher sends it too */ } }
      const released = releaseSteamInputBeforeExit();
      testChannelEmit({ t: 'steamInput', action: 'release', appId: steamForceInputPlanValue.appId, ok: released.ok });
      updateLog(`[loadkit] before-quit: steam input released ${released.ok ? 'ok' : `FAILED (${released.error})`} in ${released.ms} ms`);
      // No `steam` on PATH (e.g. Flatpak): the old async path still has openExternal.
      if (!released.ok) void fireSteamForceInput({ url: STEAM_FORCE_INPUT_RELEASE_URL });
    });
    app.on('before-quit', () => {
      updateLog('[loadkit] before-quit: arming exit deadline');
      // The EXTERNAL killer is the one that actually works. An in-process timer cannot: the
      // instrumented 0.1.36 run logged "arming" and then nothing, with the process alive minutes
      // later — once app.quit() starts tearing Electron down, this process stops pumping JS
      // timers, so a setTimeout scheduled here is unreachable by construction. A detached watcher
      // outside our process is immune to that (and to anything holding the threadpool, as the evdev
      // reader once did). See exit-killer.ts.
      const armed = spawnExitKiller({ log: updateLog });
      updateLog(`[loadkit] external exit killer armed: ${String(armed)}`);
      // Kept as the polite path for the case where the loop IS still running (a normal desktop
      // quit with no stuck device read): it exits cleanly before the killer's deadline. It costs
      // nothing when its timer never fires, which on this hardware is every time.
      exitWatchdog('before-quit');
    });
    ipcMain.handle('loadkit:installUpdateNow', () => {
      updateLog('[loadkit] installUpdateNow pressed');
      const result = updater?.installNow() ?? { kind: 'not-ready' as const };
      updateLog(`[loadkit] installNow result: ${JSON.stringify(result)}`);
      return result;
    });
    // Settings → System → Quit Loadkit. In Game Mode there is no chrome, menu or keyboard, so
    // without this the only exit was Steam's overlay. Goes through app.quit() so before-quit
    // work (Steam Input release, diagnostics flush, update-on-quit) runs exactly as on any quit.
    // The watchdog is armed by the before-quit handler above, which app.quit() emits — NOT here
    // after the call, where it never ran if app.quit() did not return promptly.
    ipcMain.handle('loadkit:quit', () => { updateLog('[loadkit] quit requested from settings'); app.quit(); return true; });
    // `updater` is undefined when initUpdater threw (see the try/catch above) — report that as a
    // FAILED check rather than "never", because it is a real failure and hiding it is how the
    // 2026-08-28 investigation lost two hours.
    // Writes userData/diagnostics-snapshot.json — the file that makes a remote diagnosis
    // possible at all. See DiagnosticsSnapshot in shared/types.ts for why this exists.
    //
    // Never throws and never blocks the renderer on failure: this is an observability aid, and an
    // app that dies because it could not write its own debug file would be a poor trade.
    ipcMain.handle('loadkit:writeDiagnosticsSnapshot', (_e, renderer: unknown) => {
      // Cached so main can REWRITE the snapshot later without the renderer asking again. Without
      // this the file froze at launch+0.7s showing `lastCheck: "checking"` forever — the single
      // field a broken updater is diagnosed from, permanently stale, because the renderer had no
      // reason to write again. Found by reading the first snapshot this feature ever produced.
      lastRendererPayload = renderer;
      return writeSnapshot(renderer);
    });

    const writeSnapshot = (renderer: unknown): { path: string } | null => {
      try {
        const p = detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay(), readDmiProductName());
        const r = (renderer ?? {}) as { display?: unknown; input?: unknown; nav?: unknown };
        const snapshot = {
          writtenAt: new Date().toISOString(),
          app: { version: app.getVersion(), packaged: app.isPackaged },
          platform: {
            os: p.os,
            isSteamDeck: p.isSteamDeck,
            isGameMode: p.isGameMode,
            deviceClass: p.deviceClass,
            screen: p.screen,
            // The raw inputs the detection is derived from, so a wrong answer is traceable to
            // its cause rather than just being wrong. XDG_CURRENT_DESKTOP in particular is
            // unreadable from outside the process on this device.
            env: {
              xdgCurrentDesktop: process.env.XDG_CURRENT_DESKTOP,
              display: process.env.DISPLAY,
              waylandDisplay: process.env.WAYLAND_DISPLAY,
              isAppImage: Boolean(process.env.APPIMAGE),
            },
          },
          display: r.display,
          input: r.input,
          // Renderer-owned, like display/input; see DiagnosticsSnapshot.nav. Passed through
          // verbatim so a reader-activity rewrite (the throttled main-side rewrite) carries the
          // last trail the renderer sent rather than dropping it.
          nav: r.nav,
          update: {
            status: updater?.getStatus() ?? { kind: 'idle' },
            lastCheck: updater?.getLastCheck() ?? { state: 'failed', detail: 'updater not started' },
          },
          // Referenced before its `const` below in source order, but never called until an IPC
          // handler fires (after whenReady's synchronous setup — including that declaration —
          // has already run), so evdevGamepadReader is always initialized by call time. See
          // GamepadReaderSnapshot in shared/types.ts for what these fields discriminate; on
          // non-Linux the underlying GamepadReader never started, so this reports empty/zero.
          gamepadReader: evdevGamepadReader.getState(),
          // See DiagnosticsSnapshot.steamForceInput in shared/types.ts for why this exists: the
          // only way to confirm on real hardware that steam://forceinputappid/<AppID> actually
          // fired (and how). `appId` reflects the plan even before any fire has happened yet.
          steamForceInput: steamForceInputPlanValue
            ? { appId: steamForceInputPlanValue.appId, ...steamForceInputState }
            : null,
          ...diagnosticsDeveloperFields(developerSsh.state().on),
        };
        const out = join(app.getPath('userData'), 'diagnostics-snapshot.json');
        // temp+rename so a reader never sees a half-written file.
        const tmp = `${out}.tmp`;
        writeFileSync(tmp, JSON.stringify(snapshot, null, 2));
        renameSync(tmp, out);
        return { path: out };
      } catch (err) {
        console.warn('[loadkit] could not write diagnostics snapshot', err);
        return null;
      }
    };

    // The snapshot as text, for Settings -> "Copy diagnostics". Refreshes first so the copy is
    // current, then reads the file back; rejects (renderer shows the error) if it cannot.
    ipcMain.handle('loadkit:readDiagnostics', () => {
      const written = writeSnapshot(lastRendererPayload);
      if (!written) throw new Error('Could not write the diagnostics snapshot');
      return JSON.stringify(JSON.parse(readFileSync(written.path, 'utf-8')), null, 2);
    });

    // Re-write whenever the UPDATER's state changes. That state lives in main and changes long
    // after the renderer's last write — a check that resolves (or fails) 30s in must not leave
    // the file claiming "checking".
    onUpdateStatusChange = () => {
      if (lastRendererPayload !== undefined) writeSnapshot(lastRendererPayload);
    };

    ipcMain.handle('loadkit:getAppInfo', () => ({
      version: app.getVersion(),
      updateStatus: updater?.getStatus() ?? { kind: 'idle' },
      lastCheck: updater?.getLastCheck()
        ?? { state: 'failed', detail: 'the updater could not be started' },
    }));
    // One-button launch for a library entry, store-agnostic: launchGame (launch/game-launch.ts)
    // picks the right protocol URL (steam://, heroic://) per InstalledGame.store and hands it to
    // the OS via shell.openExternal.
    ipcMain.handle('loadkit:launchGame', (_e, installed) => {
      guardGameRequest(_e);
      // The test suite's launch lock (test-channel/gates.ts): refused like a launch that did not go out, before anything below runs.
      return gateLaunchGame(launchBlocked, installed, async () => {
        // A Steam game must get the controller; Loadkit's pin would keep it (see createSteamInputArbiter).
        if (installed?.store === 'steam') await steamHandoff.gameLaunching();
        const result = await launchInstalledGame(installed);
        if (installed?.store === 'steam' && !result?.ok) steamHandoff.launchFailed();
        // Home's "Continue playing" reads this. Only a launch that actually went out counts.
        if (result?.ok && installed?.store && installed?.appId) {
          recordGamePlayed(gameRecentsPath(), `${installed.store}:${installed.appId}`, new Date().toISOString());
        }
        return result;
      });
    });
    ipcMain.handle('loadkit:getGameRecents', () => readGameRecents(gameRecentsPath()));
    async function launchManagedEpic(job: NonNullable<ReturnType<ManagedEpicInstallService['readyJob']>>) {
      let backend: LegendaryBackend;
      try { backend = await epicBackend(); } catch { return { ok: false as const, reason: 'open-failed' as const }; }
      // One credential session per launch: online with a refreshed lease, or offline from the stored account.
      const leases = createEpicLaunchLeases({ local: epicLocal, job, backend: epicBackend, hasSession: async () => !!(await auth.getSession().catch(() => null)) });
      return launchManagedEpicGame(job, {
        runner, backend,
        lease: (_job, signal) => leases.lease(signal),
        savePath: leases.savePath, cloudSupported: leases.cloudSupported,
        online: () => leases.online(new AbortController().signal),
        quiesce: managedEpic.quiesce,
        checkContent: current => managedEpic.checkContent(current.id),
        cachedContent: current => managedEpic.cachedContent(current.id),
        cloud: managedEpic.cloudSaves,
        beforeSpawn: () => managedAccess.authorize(job, { offline: leases.isOffline() }),
        diagnostic: ({ event, code }) => console.info('[loadkit] epic', event, code),
        profile: (current, signal) => launchProfiles.effectiveForLaunch(current, signal),
        launchNotice: current => launchProfiles.takeLaunchNotice(current.id),
        recordRun: current => launchProfiles.recordRun(current),
        refresh: currentJob,
      });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same untyped IPC payload as before this wrapper existed
    async function launchInstalledGame(installed: any) {
      if (installed?.store === 'gog') {
        const session = await auth.getSession();
        const job = managedGog.readyJob(installed.appId, session?.userId);
        return launchManagedGogGame(job, { runnerService: runner, beforeSpawn: job ? () => managedAccess.authorize(job) : undefined,
          profile: (current, signal) => launchProfiles.effectiveForLaunch(current, signal),
          launchNotice: current => launchProfiles.takeLaunchNotice(current.id), recordRun: current => launchProfiles.recordRun(current),
          refresh: currentJob, diagnostic: ({ event, code }) => console.info('[loadkit] gog', event, code) });
      }
      if (installed?.store === 'epic') {
        // Offline there is no session; the owner then comes from the stored Epic account bound to this token.
        return launchEpicInstalled(installed.appId, { owner: () => epicLocal.resolveOwner(), service: managedEpic,
          launchManaged: launchManagedEpic, launchHeroic: () => launchGame(installed, shell.openExternal) });
      }
      if (installed?.store === 'battlenet') {
        if (!scanBattleNet(battleNetDeps()).some(game => game.appId === installed.appId)) return { ok: false, reason: 'not-found' };
        return openBattleNet(battleNetDeps(), shell.openPath);
      }
      // A mod is not a game: it starts through the mods service (its page, or a Steam tile's play request), never from here.
      if (installed?.store === 'mod') return { ok: false, reason: 'unsupported-store' as const };
      if (installed.store === 'manual' && typeof installed.appId === 'string' && installed.appId.startsWith(PUSHED_APP_ID_PREFIX)) {
        const r = await developerTools.playGame(installed.appId.slice(PUSHED_APP_ID_PREFIX.length));
        // `notice` is what the tile shows, so the person reads the actual reason.
        return r.ok ? { ok: true } : { ok: false, reason: 'pushed-game', notice: r.error };
      }
      if (installed.store === 'manual') {
        return launchManualGame(installed.appId, {
          readManualGames: () => readManualGames({
            userDataDir: app.getPath('userData'),
            fs: { readFileSync, writeFileSync, existsSync, rmSync },
          }),
          exists: existsSync,
          spawn: (cmd, args, opts) => spawn(cmd, args, { env: childProcessEnv(), ...opts }),
        });
      }
      if (installed?.store === 'steam' && installed.appId === '70') {
        try {
          const current = scanRecipeInstalls().installed.find(game => game.store === 'steam' && game.appId === '70' && game.installDir === installed.installDir);
          if (!current) return { ok: false, reason: 'This Half-Life installation is no longer available' };
          return await mods.withBaseLaunch(await inspectModInstallation(current), () => launchGame(current, shell.openExternal));
        }
        catch (error) { return { ok: false, reason: error instanceof Error ? error.message : 'Half-Life is unavailable' }; }
      }
      return launchGame(installed, shell.openExternal);
    }
    // A press belongs to the game while one is in front of Loadkit (gamepad/game-gate.ts): a Steam game (the
    // reaper scan the Steam Input arbiter uses), a game Loadkit's runner started, or anything else Loadkit
    // spawned. So does a press while Steam's UI has the focus (its menu). Gamescope's root on :0 says who is in front (Loadkit itself draws on :1); without it, Electron's
    // focus does. Checked when a press arrives, not polled.
    const xpropFront = promisify(execFile);
    const gameGate = createGameGate({
      pid: process.pid,
      gameRunning: async () => runner.processes.anyLaunched() || scanOtherSteamGame(steamForceInputPlanValue?.appId ?? ''),
      front: readGamescopeFront({
        displays: [...new Set([':0', process.env['DISPLAY'] ?? ':0'])],
        xprop: async (display) => (await xpropFront('xprop', ['-display', display, '-root', 'GAMESCOPE_FOCUSED_WINDOW', 'GAMESCOPE_FOCUSED_APP', 'GAMESCOPE_FOCUSABLE_WINDOWS'],
          { timeout: 1000, encoding: 'utf8' })).stdout,
      }),
      startedByLoadkit: (pid) => descendsFrom(pid, process.pid, async (at) => parentFromStat(await readFile(`/proc/${at}/stat`, 'utf8').catch(() => ''))),
      windowFocused: () => BrowserWindow.getFocusedWindow() !== null,
      log: (suspended, via, why) => reportGate(suspended, via, why),
    });
    reportGate = (suspended, via, why) => {
      diagnostics.log.info('gamepad.gate', { suspended, via, why });
      testChannelEmit({ t: 'gate', suspended, via, why });
    };
    steamHandoff.ready({
      gate: gameGate,
      runnerRunning: () => runner.processes.anyLaunched(),
      // The pin follows gamescope's focused app, or no pad can move Steam's menu (createSteamInputArbiter).
      watchFocus: () => watchFocusedApp({
        display: ':0',
        spawn: (file, args) => spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'] }),
        onApp: (app) => {
          // A press right after the focus moves must not reuse the gate's answer from before it (LOAD-159).
          gameGate.invalidate();
          void steamInputArbiter.focusedApp(app);
        },
        log: (message) => console.warn(`[loadkit] ${message}`),
      }),
    });
    // Main-process evdev gamepad reader: reads /dev/input/eventN directly instead of relying on
    // Chromium's Gamepad API, which measurably binds the wrong device under Steam Input (see
    // the commit message for the two on-hardware measurements). No-ops on non-Linux; on Linux it
    // runs ALONGSIDE the renderer's GamepadPoller (still needed for desktop/non-Steam Linux,
    // macOS, Windows), so useInput.ts dedupes if both ever report the same press.
    //
    // Wrapped in createGamepadIntentForwarder so the diagnostics snapshot's gamepadReader fields
    // (eventsRead/intentsEmitted/lastIntent) keep advancing while the pad is actually in use,
    // instead of freezing at whatever they were at launch (see that module's doc comment — the
    // snapshot is otherwise only rewritten on renderer-side state changes, and once modality is
    // 'gamepad' further intents change nothing renderer-side). `rewriteSnapshot` reuses
    // `onUpdateStatusChange`'s existing "rewrite from the last cached renderer payload" path
    // rather than duplicating it; throttled to at most once per 2s by default so a pad streaming
    // ~1k events/s doesn't turn into a disk write per event.
    // The test channel sees a press the game gate holds; the renderer reports the rest, so the source device
    // node(s) ride along with the intent, and only while the channel is on (gamepad/evdev-route.ts).
    // A press that reaches no input hook used to vanish without a trace (LOAD-155: early presses after a cold
    // start). Main reports one with no window; the preload reports one that arrived before the renderer's
    // input hook subscribed. Logged for the first few only, so a pad held through a slow start can't flood the log.
    let droppedLogged = 0;
    const reportDroppedPress = (intent: NavIntent, why: 'noWindow' | 'rendererNotReady', node?: string) => {
      if (droppedLogged < 20) { droppedLogged += 1; diagnostics.log.info('gamepad.dropped', { intent, why }); }
      testChannelEmit({ t: 'press', path: 'evdev', intent, fate: 'dropped', why, ...(node ? { node } : {}) });
    };
    ipcMain.handle('loadkit:gamepadDropped', (_e, intent: unknown, node: unknown) => {
      if (typeof intent !== 'string' || intent.length > 32) return;
      reportDroppedPress(intent as NavIntent, 'rendererNotReady', typeof node === 'string' && node.length <= 512 ? node : undefined);
    });
    const forwardEvdevIntent = createGamepadIntentForwarder({
      sendToRenderer: (intent, node) => {
        if (activeWebContents && !activeWebContents.isDestroyed()) {
          activeWebContents.send('loadkit:gamepadIntent', intent, ...(testChannel.enabled && node ? [node] : []));
        } else {
          reportDroppedPress(intent, 'noWindow', node);
        }
      },
      rewriteSnapshot: () => onUpdateStatusChange?.(),
    });
    const onEvdevIntent = routeEvdevIntents({ gate: steamHandoff.readerGate, forward: forwardEvdevIntent, emit: (e) => testChannelEmit(e) });
    // loadkit-engine reads the pads when it is turned on, else the reader in this process (gamepad/controller-input.ts).
    let engineOwnsPads = false;
    ipcMain.handle('loadkit:engineOwnsPads', () => engineOwnsPads);
    const engineWanted = engineInputWanted({ platform: process.platform, env: process.env, userData: app.getPath('userData') });
    const evdevGamepadReader = evdevGamepadReaderRef = createControllerInput({
      engine: engineWanted ? (onDevicesChanged, onGiveUp) => createEngineReader({
        start: () => spawnEngine(engineBinary({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() })),
        steamSlotFile: process.env['SteamVirtualGamepadInfo'] ?? null,
        debug: process.env['LOADKIT_GAMEPAD_DEBUG'] === '1',
        log: (message) => { console.warn(message); diagnostics.log.info('gamepad.engine', { message }); },
        onIntent: onEvdevIntent,
        session: engineHandoffWanted({ engineInput: engineWanted, env: process.env, userData: app.getPath('userData') })
          ? steamHandoff.session((intent, sources) => testChannelEmit({ t: 'press', path: 'evdev', intent, fate: 'held', ...(sources.length ? { node: [...sources].sort().join(',') } : {}) }))
          : null,
        onDevicesChanged,
        onGiveUp,
      }) : null,
      builtIn: (onDevicesChanged) => createEvdevGamepadReader(onEvdevIntent, onDevicesChanged),
      onDevicesChanged: (devices) => testChannelEmit({ t: 'devices', devices }),
      onEngineOwnsPads: (owns) => {
        engineOwnsPads = owns;
        if (activeWebContents && !activeWebContents.isDestroyed()) activeWebContents.send('loadkit:engineOwnsPads', owns);
      },
      log: (message) => { console.warn(message); diagnostics.log.warn('gamepad.engine', { message }); },
    });
    app.on('before-quit', () => evdevGamepadReader.stop());
    // Feeds NoControllerHint's 'desktopLayout' case (see noControllerHint.ts): the renderer polls
    // this to learn whether the main-process reader has gamepad device nodes open that have never
    // produced an intent — the signature of Steam feeding a Desktop layout rather than the
    // gamepad. `devices` is deliberately just a count here, not the full array getState() returns.
    // The renderer's Chromium Gamepad API presses go through the same gate (useInput.ts).
    ipcMain.handle('loadkit:gamepadHeld', () => process.platform === 'linux' ? steamHandoff.suspended() : false);
    ipcMain.handle('loadkit:openSteamKeyboard', () => {
      if (!shouldOpenSteamKeyboard({ module: steamInputModule(), steamPadOpen: evdevGamepadReader.steamPadOpen() })) return false;
      void forceSteamInput({ url: STEAM_KEYBOARD_URL }, { writePipe: (url) => writeSteamPipe(url) });
      return true;
    });
    ipcMain.handle('loadkit:getGamepadReaderStats', () => {
      const state = evdevGamepadReader.getState();
      return { devices: state.devices.length, eventsRead: state.eventsRead, intentsEmitted: state.intentsEmitted };
    });
    // Background repair, not a user action: re-push corrected artwork (see ART_VERSION in
    // steam/artwork.ts) for any shortcut already in shortcuts.vdf. loadCatalog() is the same
    // live-then-seed loader the loadkit:getCatalog IPC handler uses, called directly here since
    // this is the main process's own first point of catalog access — nothing to wait on from the
    // renderer. refreshArtwork only reads shortcuts.vdf and never enrolls anything (see its
    // comment in steam/index.ts). Never blocks startup or surfaces to the user: fire-and-forget,
    // warnings logged only. Safe to run on every launch — pushArtwork's ART_VERSION stamp makes
    // an already-current grid dir a no-op.
    void loadCatalog()
      .then(({ entries }) => buildSteamService().refreshArtwork(entries))
      .then((warnings) => {
        if (warnings.length) console.warn('[loadkit] refreshArtwork warnings', warnings);
      })
      .catch((err) => console.error('[loadkit] refreshArtwork failed', err));
    // Loadkit's OWN tile. The release runbook tells the operator to add Loadkit as a non-Steam game;
    // Steam creates that shortcut with no artwork, so this fills it in. Deliberately NOT
    // chained onto loadCatalog above - this needs no catalog, and a catalog failure must not
    // take our own tile down with it. Same fire-and-forget contract: never blocks startup,
    // never surfaces to the user, warnings logged only.
    void buildSteamService()
      .refreshSelfArtwork(resolveOwnExe(process.platform, process.env, app.getPath('exe')))
      .then((warnings) => {
        if (warnings.length) console.warn('[loadkit] refreshSelfArtwork warnings', warnings);
      })
      .catch((err) => console.error('[loadkit] refreshSelfArtwork failed', err));
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  // Deliberately NOT the stock `if (process.platform !== 'darwin') app.quit()` (final review,
  // Critical 1): a benchmark run destroys every window ON PURPOSE for the duration of the capture,
  // which fires this event and used to quit the app mid-run. The guard makes exactly the same
  // decision as the stock handler in every other case — including once a run ends without having
  // been able to restore its window. See bench/quit-guard.ts.
  app.on('window-all-closed', () => benchmarkQuitGuard.onWindowAllClosed());
}
