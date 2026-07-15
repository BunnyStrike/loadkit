// Bridge surface is populated in Task 4.
import { contextBridge } from 'electron';
contextBridge.exposeInMainWorld('loadkit', {});
