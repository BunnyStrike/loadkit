import { browserLink, isTrustedDocument, preloadDocument } from '../shared/renderer-trust';
import { subscribeWithCurrent } from './subscribe-current';
import { createIntentRelay } from './intent-relay';
import { contextBridge, ipcRenderer } from 'electron';
import type { AgentRoute, DeveloperStatus, InstallProgress, LoadkitApi, NavIntent, UpdateStatus } from '../shared/types';
import type { BenchmarkApi } from '../shared/bench-types';
import type { SubmissionApi } from '../shared/submission';

// window.loadkit.benchmark.{getTarget, start, reattach, dismissResult} (Task 7). Typed against the ONE
// `BenchmarkApi` interface (bench-types.ts) that window.d.ts's ambient declaration also
// references (fix round 1, Minor) — a rename on either side is now a single type error, not a
// silent drift that only surfaces as a runtime `undefined is not a function`.
//
// Kept as a SEPARATE object spread onto `baseApi` below, rather than a field on the
// `: LoadkitApi`-typed literal directly: this file is compiled under tsconfig.node.json, which
// does NOT include src/renderer/window.d.ts's `declare module '@shared/types'` augmentation (that
// file is only part of tsconfig.json's, i.e. the renderer program's, file set) — so within THIS
// program, `LoadkitApi` still has no `benchmark` field, and assigning an object literal with an
// extra key straight to a `: LoadkitApi`-typed const would fail TypeScript's excess-property
// check. Merging via a plain (un-annotated) `api` object sidesteps that without touching
// shared/types.ts, which lane/loadkit-assets owns concurrently.
const benchmarkApi: BenchmarkApi = {
  getTarget: (gameSlug) => ipcRenderer.invoke('loadkit:benchmark:getTarget', gameSlug),
  start: (gameSlug, gameName) => ipcRenderer.invoke('loadkit:benchmark:start', gameSlug, gameName),
  check: (gameSlug) => ipcRenderer.invoke('loadkit:benchmark:check', gameSlug),
  takeReveal: () => ipcRenderer.invoke('loadkit:benchmark:takeReveal'),
  reattach: (gameSlug) => ipcRenderer.invoke('loadkit:benchmark:reattach', gameSlug),
  dismissResult: (gameSlug) => ipcRenderer.invoke('loadkit:benchmark:dismissResult', gameSlug),
  results: (gameSlug) => ipcRenderer.invoke('loadkit:benchmark:results', gameSlug),
};

// window.loadkit.submission.{context, send} (Task 10, LOAD user-submissions). Kept as a SEPARATE
// spread onto `api` below, same reason as `benchmarkApi` above: this file compiles under
// tsconfig.node.json, which does not include window.d.ts's `declare module '@shared/types'`
// augmentation, so within THIS program `LoadkitApi` has no `submission` field and an inline extra
// key on the `: LoadkitApi`-typed `baseApi` literal below would fail TypeScript's excess-property
// check. Typed against the ONE `SubmissionApi` interface (shared/submission.ts) that
// window.d.ts's ambient declaration also references, so a rename is a single type error rather
// than a silent drift - same reasoning as `benchmarkApi`.
const submissionApi: SubmissionApi = {
  context: (launcher) => ipcRenderer.invoke('loadkit:submission:context', launcher),
  send: (draft, launcher) => ipcRenderer.invoke('loadkit:submission:send', draft, launcher),
};

// Evdev presses from main, listened for from the start so a press made before the renderer's input hook mounts is
// reported as dropped instead of vanishing (LOAD-155; see intent-relay.ts).
const gamepadIntents = createIntentRelay((intent, node) => {
  void ipcRenderer.invoke('loadkit:gamepadDropped', intent, node).catch(() => undefined);
}, () => ipcRenderer.send('loadkit:inputListening'));

const baseApi: LoadkitApi = {
  sendRecipeDraft: recipeId => ipcRenderer.invoke('loadkit:recipeDrafts:send', recipeId),
  mods: {
    list: key => ipcRenderer.invoke('loadkit:mods:list', key),
    prepare: (id, mod, operation, source) => ipcRenderer.invoke('loadkit:mods:prepare', id, mod, operation, ...(source ? [source] : [])),
    commit: (token, allowRestart) => ipcRenderer.invoke('loadkit:mods:commit', token, ...(allowRestart === undefined ? [] : [allowRestart])),
    cancel: token => ipcRenderer.invoke('loadkit:mods:cancel', token),
    recover: (id, mod) => ipcRenderer.invoke('loadkit:mods:recover', id, mod),
    launch: (id, mod) => ipcRenderer.invoke('loadkit:mods:launch', id, mod),
    openSource: mod => ipcRenderer.invoke('loadkit:mods:openSource', mod),
    chooseSteamRoot: () => ipcRenderer.invoke('loadkit:mods:chooseSteamRoot'),
    configureSteam: (id, mod, allowRestart) => ipcRenderer.invoke('loadkit:mods:configureSteam', id, mod, ...(allowRestart === undefined ? [] : [allowRestart])),
    addToSteam: (mod, options) => ipcRenderer.invoke('loadkit:mods:addToSteam', mod, ...(options ? [options] : [])),
    removeFromSteam: (mod, options) => ipcRenderer.invoke('loadkit:mods:removeFromSteam', mod, ...(options ? [options] : [])),
    onPlayRequest: (cb) => {
      const listener = (_event: Electron.IpcRendererEvent, modId: string) => cb(modId);
      ipcRenderer.on('loadkit:mods:play-request', listener);
      // Main holds requests until told the listener is attached, so one made while Loadkit was starting is not lost.
      void ipcRenderer.invoke('loadkit:mods:playRequestsReady').catch(() => undefined);
      return () => ipcRenderer.removeListener('loadkit:mods:play-request', listener);
    },
    steamChangeResult: () => ipcRenderer.invoke('loadkit:mods:steamChangeResult'),
    dismissSteamChangeResult: () => ipcRenderer.invoke('loadkit:mods:dismissSteamChangeResult'),
    cancelDownload: () => ipcRenderer.invoke('loadkit:mods:cancelDownload'),
    catalogStatus: () => ipcRenderer.invoke('loadkit:mods:catalogStatus'),
    resetCatalog: () => ipcRenderer.invoke('loadkit:mods:resetCatalog'),
    libraryMods: () => ipcRenderer.invoke('loadkit:mods:libraryMods'),
    modDevices: () => ipcRenderer.invoke('loadkit:mods:modDevices'),
    addToLibrary: mod => ipcRenderer.invoke('loadkit:mods:addToLibrary', mod),
    removeFromLibrary: mod => ipcRenderer.invoke('loadkit:mods:removeFromLibrary', mod),
  },
  gameStorage: {
    get: () => ipcRenderer.invoke('loadkit:gameStorage:get'),
    select: (id) => ipcRenderer.invoke('loadkit:gameStorage:select', id),
    browse: () => ipcRenderer.invoke('loadkit:gameStorage:browse'),
  },
  gameInstall: {
    get: (gameId) => ipcRenderer.invoke('loadkit:gameInstall:get', gameId),
    start: (gameId) => ipcRenderer.invoke('loadkit:gameInstall:start', gameId),
    retry: (jobId) => ipcRenderer.invoke('loadkit:gameInstall:retry', jobId),
    cancel: (jobId) => ipcRenderer.invoke('loadkit:gameInstall:cancel', jobId),
    onChanged: (cb) => {
      const listener = (_event: Electron.IpcRendererEvent, job: Parameters<typeof cb>[0]) => cb(job);
      ipcRenderer.on('loadkit:gameInstall:changed', listener);
      return () => ipcRenderer.removeListener('loadkit:gameInstall:changed', listener);
    },
  },
  epicInstall: {
    get: (appName) => ipcRenderer.invoke('loadkit:epicInstall:get', appName),
    start: (appName) => ipcRenderer.invoke('loadkit:epicInstall:start', appName),
    adopt: (appName) => ipcRenderer.invoke('loadkit:epicInstall:adopt', appName),
    retry: (jobId) => ipcRenderer.invoke('loadkit:epicInstall:retry', jobId),
    cancel: (jobId) => ipcRenderer.invoke('loadkit:epicInstall:cancel', jobId),
    update: (jobId) => ipcRenderer.invoke('loadkit:epicInstall:update', jobId),
    repair: (jobId) => ipcRenderer.invoke('loadkit:epicInstall:repair', jobId),
    resolveCloud: (jobId, choice) => ipcRenderer.invoke('loadkit:epicInstall:resolveCloud', jobId, choice),
    adoptable: () => ipcRenderer.invoke('loadkit:epicInstall:adoptable'),
    onChanged: (cb) => {
      const listener = (_event: Electron.IpcRendererEvent, job: Parameters<typeof cb>[0]) => cb(job);
      ipcRenderer.on('loadkit:epicInstall:changed', listener);
      return () => ipcRenderer.removeListener('loadkit:epicInstall:changed', listener);
    },
  },
  launchProfile: {
    view: (store, gameId, installDir) => installDir === undefined
      ? ipcRenderer.invoke('loadkit:launchProfile:view', store, gameId)
      : ipcRenderer.invoke('loadkit:launchProfile:view', store, gameId, installDir),
    setUser: (store, gameId, layer, options, installDir) => installDir === undefined
      ? ipcRenderer.invoke('loadkit:launchProfile:setUser', store, gameId, layer, options)
      : ipcRenderer.invoke('loadkit:launchProfile:setUser', store, gameId, layer, options ?? null, installDir),
  },
  getCatalog: () => ipcRenderer.invoke('loadkit:getCatalog'),
  getGuides: () => ipcRenderer.invoke('loadkit:getGuides'),
  getPlatformInfo: () => ipcRenderer.invoke('loadkit:getPlatformInfo'),
  getPresentation: () => ipcRenderer.invoke('loadkit:getPresentation'),
  setPresentation: (v) => ipcRenderer.invoke('loadkit:setPresentation', v),
  // Apply engine (Task 5).
  planRecipeApply: (input) => ipcRenderer.invoke('loadkit:planRecipeApply', input),
  applyRecipe: (input) => ipcRenderer.invoke('loadkit:applyRecipe', input),
  getGameStatuses: () => ipcRenderer.invoke('loadkit:getGameStatuses'),
  // Delivers the current map immediately on subscribe (a push sent before subscribing is lost), then every change.
  onGameStatusesChanged: (cb) => subscribeWithCurrent(
    () => ipcRenderer.invoke('loadkit:getGameStatuses'),
    listener => {
      const handler = (_event: Electron.IpcRendererEvent, statuses: Parameters<typeof cb>[0]) => listener(statuses);
      ipcRenderer.on('loadkit:gameStatuses:changed', handler);
      return () => ipcRenderer.removeListener('loadkit:gameStatuses:changed', handler);
    },
    cb),
  listJobs: () => ipcRenderer.invoke('loadkit:listJobs'),
  onJobsChanged: (cb) => subscribeWithCurrent(
    () => ipcRenderer.invoke('loadkit:listJobs'),
    listener => {
      const handler = (_event: Electron.IpcRendererEvent, jobs: Parameters<typeof cb>[0]) => listener(jobs);
      ipcRenderer.on('loadkit:jobs:changed', handler);
      return () => ipcRenderer.removeListener('loadkit:jobs:changed', handler);
    },
    cb),
  listActivity: (limit) => ipcRenderer.invoke('loadkit:listActivity', limit),
  onActivity: (cb) => subscribeWithCurrent(
    () => ipcRenderer.invoke('loadkit:listActivity', 100),
    listener => {
      const handler = (_event: Electron.IpcRendererEvent, entries: Parameters<typeof cb>[0]) => listener(entries);
      ipcRenderer.on('loadkit:activity:changed', handler);
      return () => ipcRenderer.removeListener('loadkit:activity:changed', handler);
    },
    cb),
  listRecipeRecovery: (gameKey) => ipcRenderer.invoke('loadkit:listRecipeRecovery', gameKey),
  revertRecipe: (recipeId, gameKey) => ipcRenderer.invoke('loadkit:revertRecipe', recipeId, gameKey),
  recipeApplyStatus: (input) => ipcRenderer.invoke('loadkit:recipeApplyStatus', input),
  getSteamStatus: () => ipcRenderer.invoke('loadkit:getSteamStatus'),
  battleNetStatus: () => ipcRenderer.invoke('loadkit:battleNetStatus'),
  openBattleNet: () => ipcRenderer.invoke('loadkit:openBattleNet'),
  getBattleNet: () => ipcRenderer.invoke('loadkit:getBattleNet'),
  getGameLibrary: () => ipcRenderer.invoke('loadkit:getGameLibrary'),
  getGameCatalogStatus: () => ipcRenderer.invoke('loadkit:getGameCatalogStatus'),
  onGameCatalogChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('loadkit:gameCatalogChanged', handler);
    return () => ipcRenderer.removeListener('loadkit:gameCatalogChanged', handler);
  },
  onLibraryChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('loadkit:libraryChanged', handler);
    return () => ipcRenderer.removeListener('loadkit:libraryChanged', handler);
  },
  getGameRecents: () => ipcRenderer.invoke('loadkit:getGameRecents'),
  getAppInfo: () => ipcRenderer.invoke('loadkit:getAppInfo'),
  readDiagnostics: () => ipcRenderer.invoke('loadkit:readDiagnostics'),
  writeDiagnosticsSnapshot: (renderer) => ipcRenderer.invoke('loadkit:writeDiagnosticsSnapshot', renderer),
  launchGame: (installed) => ipcRenderer.invoke('loadkit:launchGame', installed),
  pickGameExecutable: () => ipcRenderer.invoke('loadkit:pickGameExecutable'),
  addManualGame: (input) => ipcRenderer.invoke('loadkit:addManualGame', input),
  removeManualGame: (id) => ipcRenderer.invoke('loadkit:removeManualGame', id),
  isAddedToSteam: (entry) => ipcRenderer.invoke('loadkit:isAddedToSteam', entry),
  addToSteam: (entry) => ipcRenderer.invoke('loadkit:addToSteam', entry),
  removeFromSteam: (entry) => ipcRenderer.invoke('loadkit:removeFromSteam', entry),
  launchExternal: (entry) => ipcRenderer.invoke('loadkit:launchExternal', entry),
  installChrome: () => ipcRenderer.invoke('loadkit:installChrome'),
  isInstalled: (entry) => ipcRenderer.invoke('loadkit:isInstalled', entry),
  installApp: (entry) => ipcRenderer.invoke('loadkit:installApp', entry),
  uninstallApp: (entry) => ipcRenderer.invoke('loadkit:uninstallApp', entry),
  updateApp: (entry) => ipcRenderer.invoke('loadkit:updateApp', entry),
  launchApp: (entry) => ipcRenderer.invoke('loadkit:launchApp', entry),
  onInstallProgress: (cb) => {
    const listener = (_e: unknown, p: InstallProgress) => cb(p);
    ipcRenderer.on('loadkit:installProgress', listener);
    return () => ipcRenderer.removeListener('loadkit:installProgress', listener);
  },
  onGamepadIntent: (cb) => gamepadIntents.subscribe(cb),
  onEngineOwnsPads: (cb) => {
    const listener = (_e: unknown, owns: boolean) => cb(owns);
    ipcRenderer.on('loadkit:engineOwnsPads', listener);
    void ipcRenderer.invoke('loadkit:engineOwnsPads').then(cb, () => undefined);
    return () => ipcRenderer.removeListener('loadkit:engineOwnsPads', listener);
  },
  getGamepadReaderStats: () => ipcRenderer.invoke('loadkit:getGamepadReaderStats'),
  gamepadHeld: () => ipcRenderer.invoke('loadkit:gamepadHeld'),
  openSteamKeyboard: () => ipcRenderer.invoke('loadkit:openSteamKeyboard'),
  testChannel: {
    enabled: () => ipcRenderer.invoke('loadkit:testChannelEnabled'),
    // Not awaited: a report must never slow or fail the press it describes.
    emit: (e) => { void ipcRenderer.invoke('loadkit:testChannelEvent', e).catch(() => undefined); },
  },
  signIn: (email, password) => ipcRenderer.invoke('loadkit:signIn', email, password),
  signUp: (email, password, name) => ipcRenderer.invoke('loadkit:signUp', email, password, name),
  signOut: () => ipcRenderer.invoke('loadkit:signOut'),
  getSession: () => ipcRenderer.invoke('loadkit:getSession'),
  openAccountPage: () => ipcRenderer.invoke('loadkit:openAccountPage'),
  startDeviceLogin: () => ipcRenderer.invoke('loadkit:startDeviceLogin'),
  pollDeviceLogin: () => ipcRenderer.invoke('loadkit:pollDeviceLogin'),
  cancelDeviceLogin: () => ipcRenderer.invoke('loadkit:cancelDeviceLogin'),
  accountSync: {
    get: () => ipcRenderer.invoke('loadkit:accountSync:get'),
    set: (store, enabled) => ipcRenderer.invoke('loadkit:accountSync:set', store, enabled),
  },
  gog: {
    getLibrary: () => ipcRenderer.invoke('loadkit:gog:getLibrary'),
    connect: () => ipcRenderer.invoke('loadkit:gog:connect'),
    confirm: (id, replace) => ipcRenderer.invoke('loadkit:gog:confirm', id, replace),
    cancel: () => ipcRenderer.invoke('loadkit:gog:cancel'),
    refresh: () => ipcRenderer.invoke('loadkit:gog:refresh'),
    disconnect: () => ipcRenderer.invoke('loadkit:gog:disconnect'),
    save: () => ipcRenderer.invoke('loadkit:gog:save'),
    disconnectEverywhere: () => ipcRenderer.invoke('loadkit:gog:disconnectEverywhere'),
  },
  epic: {
    getLibrary: () => ipcRenderer.invoke('loadkit:epic:getLibrary'),
    connect: () => ipcRenderer.invoke('loadkit:epic:connect'),
    confirm: (id, replace) => ipcRenderer.invoke('loadkit:epic:confirm', id, replace),
    cancel: () => ipcRenderer.invoke('loadkit:epic:cancel'),
    refresh: () => ipcRenderer.invoke('loadkit:epic:refresh'),
    disconnect: () => ipcRenderer.invoke('loadkit:epic:disconnect'),
    save: () => ipcRenderer.invoke('loadkit:epic:save'),
    disconnectEverywhere: () => ipcRenderer.invoke('loadkit:epic:disconnectEverywhere'),
  },
  steam: {
    getLibrary: () => ipcRenderer.invoke('loadkit:steam:getLibrary'),
    startLink: (openBrowser) => ipcRenderer.invoke('loadkit:steam:startLink', openBrowser),
    getLink: (id) => ipcRenderer.invoke('loadkit:steam:getLink', id),
    confirmLink: (id, replace) => ipcRenderer.invoke('loadkit:steam:confirmLink', id, replace),
    cancelLink: (id) => ipcRenderer.invoke('loadkit:steam:cancelLink', id),
    refresh: () => ipcRenderer.invoke('loadkit:steam:refresh'),
    disconnect: () => ipcRenderer.invoke('loadkit:steam:disconnect'),
    install: (appId) => ipcRenderer.invoke('loadkit:steam:install', appId),
  },
  getLibrary: () => ipcRenderer.invoke('loadkit:getLibrary'),
  toggleFavorite: (slug, on) => ipcRenderer.invoke('loadkit:toggleFavorite', slug, on),
  recordLaunch: (slug) => ipcRenderer.invoke('loadkit:recordLaunch', slug),
  getPinnedGames: () => ipcRenderer.invoke('loadkit:getPinnedGames'),
  setGamePinned: (gameKey, on) => ipcRenderer.invoke('loadkit:setGamePinned', gameKey, on),
  onPinnedGamesChanged: (cb) => subscribeWithCurrent(
    () => ipcRenderer.invoke('loadkit:getPinnedGames'),
    listener => {
      const handler = (_event: Electron.IpcRendererEvent, keys: string[]) => listener(keys);
      ipcRenderer.on('loadkit:pinnedGames:changed', handler);
      return () => ipcRenderer.removeListener('loadkit:pinnedGames:changed', handler);
    },
    cb,
  ),
  getUpdateStatus: () => ipcRenderer.invoke('loadkit:getUpdateStatus'),
  installUpdateNow: () => ipcRenderer.invoke('loadkit:installUpdateNow'),
  quit: () => ipcRenderer.invoke('loadkit:quit'),
  onUpdateStatus: (cb) => {
    const listener = (_e: unknown, s: UpdateStatus) => cb(s);
    ipcRenderer.on('loadkit:updateStatus', listener);
    return () => ipcRenderer.removeListener('loadkit:updateStatus', listener);
  },
  developer: {
    getStatus: () => ipcRenderer.invoke('loadkit:developer:getStatus'),
    unlock: () => ipcRenderer.invoke('loadkit:developer:unlock'),
    hide: () => ipcRenderer.invoke('loadkit:developer:hide'),
    setAccess: (on: boolean) => ipcRenderer.invoke('loadkit:developer:setAccess', on),
    setDevtools: (on: boolean) => ipcRenderer.invoke('loadkit:developer:setDevtools', on),
    extend: () => ipcRenderer.invoke('loadkit:developer:extend'),
    startPairing: () => ipcRenderer.invoke('loadkit:developer:startPairing'),
    stopPairing: () => ipcRenderer.invoke('loadkit:developer:stopPairing'),
    confirmPairedKey: (accept: boolean) => ipcRenderer.invoke('loadkit:developer:confirmPairedKey', accept),
    removeKey: (fingerprint: string) => ipcRenderer.invoke('loadkit:developer:removeKey', fingerprint),
    listExistingKeys: () => ipcRenderer.invoke('loadkit:developer:listExistingKeys'),
    clearLogs: () => ipcRenderer.invoke('loadkit:developer:clearLogs'),
    addExistingKey: (fingerprint: string) => ipcRenderer.invoke('loadkit:developer:addExistingKey', fingerprint),
    setTool: (tool, on) => ipcRenderer.invoke('loadkit:developer:setTool', tool, on),
    getLogs: () => ipcRenderer.invoke('loadkit:developer:getLogs'),
    exportLogs: () => ipcRenderer.invoke('loadkit:developer:exportLogs'),
    runDoctor: () => ipcRenderer.invoke('loadkit:developer:runDoctor'),
    rescanInbox: () => ipcRenderer.invoke('loadkit:developer:rescanInbox'),
    removePushed: (kind, name) => ipcRenderer.invoke('loadkit:developer:removePushed', kind, name),
    playPushedGame: (id) => ipcRenderer.invoke('loadkit:developer:playPushedGame', id),
    stopPushedGame: (id) => ipcRenderer.invoke('loadkit:developer:stopPushedGame', id),
    followTrack: (id, track) => ipcRenderer.invoke('loadkit:developer:followTrack', id, track),
    removePushedGame: (id) => ipcRenderer.invoke('loadkit:developer:removePushedGame', id),
    runBuild: (name) => ipcRenderer.invoke('loadkit:developer:runBuild', name),
    rotateAgentToken: () => ipcRenderer.invoke('loadkit:developer:rotateAgentToken'),
    onAgentNavigate: (cb) => {
      const handler = (_event: Electron.IpcRendererEvent, route: AgentRoute) => cb(route);
      ipcRenderer.on('loadkit:agent:navigate', handler);
      return () => ipcRenderer.removeListener('loadkit:agent:navigate', handler);
    },
    onChanged: (cb) => subscribeWithCurrent(
      () => ipcRenderer.invoke('loadkit:developer:getStatus'),
      listener => {
        const handler = (_event: Electron.IpcRendererEvent, status: DeveloperStatus) => listener(status);
        ipcRenderer.on('loadkit:developer:changed', handler);
        return () => ipcRenderer.removeListener('loadkit:developer:changed', handler);
      },
      cb,
    ),
  },
  flags: {
    get: () => ipcRenderer.invoke('loadkit:flags:get'),
    setBeta: (on: boolean) => ipcRenderer.invoke('loadkit:flags:setBeta', on),
  },
  telemetry: {
    get: () => ipcRenderer.invoke('loadkit:telemetry:get'),
    decide: (on: boolean) => ipcRenderer.invoke('loadkit:telemetry:decide', on),
    setEnabled: (on: boolean) => ipcRenderer.invoke('loadkit:telemetry:setEnabled', on),
    resetInstallId: () => ipcRenderer.invoke('loadkit:telemetry:resetInstallId'),
  },
  minecraft: {
    state: () => ipcRenderer.invoke('loadkit:minecraft:state'),
    pin: (tile) => ipcRenderer.invoke('loadkit:minecraft:pin', tile),
    unpin: (key) => ipcRenderer.invoke('loadkit:minecraft:unpin', key),
    launch: (tile) => ipcRenderer.invoke('loadkit:minecraft:launch', tile),
  },
};
const api = { ...baseApi, benchmark: benchmarkApi, submission: submissionApi };
const documentUrl = preloadDocument(process.argv);
if (process.isMainFrame && isTrustedDocument(window.location.href, documentUrl)) {
  contextBridge.exposeInMainWorld('loadkit', api);
  ipcRenderer.on('loadkit:gamepadIntent', (_e: unknown, intent: NavIntent, node?: string) => gamepadIntents.receive(intent, node));
  // Capture ordinary and auxiliary link activation before the renderer navigates. Synthetic
  // events never open the system browser; keyboard/controller button activation remains a
  // genuine browser event. Main independently validates sender and URL before opening.
  const followLink = (event: MouseEvent) => {
    const anchor = event.composedPath().find(node => node instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
    if (!anchor || isTrustedDocument(anchor.href, documentUrl)) return;
    event.preventDefault();
    if (!event.isTrusted || (event.type === 'auxclick' && event.button !== 1)) return;
    const url = browserLink(anchor.href);
    if (url) void ipcRenderer.invoke('loadkit:openBrowserLink', url).catch(() => {
      console.warn('[loadkit] Browser link could not be opened.');
    });
  };
  window.addEventListener('click', followLink, true);
  window.addEventListener('auxclick', followLink, true);
}
