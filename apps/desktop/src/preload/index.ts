import { contextBridge, ipcRenderer } from 'electron';
import type { InstallProgress, LoadkitApi } from '../shared/types';

const api: LoadkitApi = {
  getCatalog: () => ipcRenderer.invoke('loadkit:getCatalog'),
  getPlatformInfo: () => ipcRenderer.invoke('loadkit:getPlatformInfo'),
  getSteamStatus: () => ipcRenderer.invoke('loadkit:getSteamStatus'),
  isAddedToSteam: (entry) => ipcRenderer.invoke('loadkit:isAddedToSteam', entry),
  addToSteam: (entry) => ipcRenderer.invoke('loadkit:addToSteam', entry),
  removeFromSteam: (entry) => ipcRenderer.invoke('loadkit:removeFromSteam', entry),
  launchExternal: (entry) => ipcRenderer.invoke('loadkit:launchExternal', entry),
  installChrome: () => ipcRenderer.invoke('loadkit:installChrome'),
  isInstalled: (entry) => ipcRenderer.invoke('loadkit:isInstalled', entry),
  installApp: (entry) => ipcRenderer.invoke('loadkit:installApp', entry),
  uninstallApp: (entry) => ipcRenderer.invoke('loadkit:uninstallApp', entry),
  launchApp: (entry) => ipcRenderer.invoke('loadkit:launchApp', entry),
  onInstallProgress: (cb) => {
    const listener = (_e: unknown, p: InstallProgress) => cb(p);
    ipcRenderer.on('loadkit:installProgress', listener);
    return () => ipcRenderer.removeListener('loadkit:installProgress', listener);
  },
};
contextBridge.exposeInMainWorld('loadkit', api);
