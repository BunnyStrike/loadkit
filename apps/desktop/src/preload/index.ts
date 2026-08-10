import { contextBridge, ipcRenderer } from 'electron';
import type { InstallProgress, LoadkitApi, NavIntent } from '../shared/types';

const api: LoadkitApi = {
  getCatalog: () => ipcRenderer.invoke('loadkit:getCatalog'),
  getPlatformInfo: () => ipcRenderer.invoke('loadkit:getPlatformInfo'),
  getSteamStatus: () => ipcRenderer.invoke('loadkit:getSteamStatus'),
  getGameLibrary: () => ipcRenderer.invoke('loadkit:getGameLibrary'),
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
  onGamepadIntent: (cb) => {
    const listener = (_e: unknown, intent: NavIntent) => cb(intent);
    ipcRenderer.on('loadkit:gamepadIntent', listener);
    return () => ipcRenderer.removeListener('loadkit:gamepadIntent', listener);
  },
  signIn: (email, password) => ipcRenderer.invoke('loadkit:signIn', email, password),
  signUp: (email, password, name) => ipcRenderer.invoke('loadkit:signUp', email, password, name),
  signOut: () => ipcRenderer.invoke('loadkit:signOut'),
  getSession: () => ipcRenderer.invoke('loadkit:getSession'),
  getLibrary: () => ipcRenderer.invoke('loadkit:getLibrary'),
  toggleFavorite: (slug, on) => ipcRenderer.invoke('loadkit:toggleFavorite', slug, on),
  recordLaunch: (slug) => ipcRenderer.invoke('loadkit:recordLaunch', slug),
};
contextBridge.exposeInMainWorld('loadkit', api);
