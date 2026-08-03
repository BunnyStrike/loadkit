import type { LoadkitApi } from '@shared/types';

declare global {
  interface Window {
    loadkit: LoadkitApi;
  }

  // Battery Status API — deprecated from the DOM spec (so lib.dom.d.ts doesn't declare it) but
  // still present in Chromium/Electron, which is all this renderer ever runs in. See
  // components/MotionArt.tsx for why we still gate on it.
  interface BatteryManager extends EventTarget {
    charging: boolean;
    level: number;
  }

  interface Navigator {
    getBattery?: () => Promise<BatteryManager>;
  }
}

export {};
