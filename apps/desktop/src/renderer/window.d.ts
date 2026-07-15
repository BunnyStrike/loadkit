import type { LoadkitApi } from '@shared/types';

declare global {
  interface Window {
    loadkit: LoadkitApi;
  }
}

export {};
