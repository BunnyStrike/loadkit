import { contextBridge, ipcRenderer } from 'electron';
import type { LoadkitApi } from '../shared/types';

const api: LoadkitApi = {
  getCatalog: () => ipcRenderer.invoke('loadkit:getCatalog'),
  getPlatformInfo: () => ipcRenderer.invoke('loadkit:getPlatformInfo'),
  getSteamStatus: () => ipcRenderer.invoke('loadkit:getSteamStatus'),
  isAddedToSteam: (entry) => ipcRenderer.invoke('loadkit:isAddedToSteam', entry),
  addToSteam: (entry) => ipcRenderer.invoke('loadkit:addToSteam', entry),
  removeFromSteam: (entry) => ipcRenderer.invoke('loadkit:removeFromSteam', entry),
  launchExternal: (entry) => ipcRenderer.invoke('loadkit:launchExternal', entry),
  installChrome: () => ipcRenderer.invoke('loadkit:installChrome'),
};
contextBridge.exposeInMainWorld('loadkit', api);
