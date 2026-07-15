import { contextBridge, ipcRenderer } from 'electron';
import type { LoadkitApi } from '../shared/types';

const api: LoadkitApi = {
  getCatalog: () => ipcRenderer.invoke('loadkit:getCatalog'),
  getPlatformInfo: () => ipcRenderer.invoke('loadkit:getPlatformInfo'),
};
contextBridge.exposeInMainWorld('loadkit', api);
