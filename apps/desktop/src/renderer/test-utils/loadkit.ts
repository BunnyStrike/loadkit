import type { Mock } from 'vitest';

/** The bridge main gives the renderer, as a test fills it in: every method a mock. */
export type MockedBridge = Record<string, Mock> & { mods: Record<string, Mock> };

/** Puts a partial bridge where the renderer looks for `window.loadkit`. */
export function installLoadkit(bridge: object): void {
  Object.defineProperty(window, 'loadkit', { configurable: true, writable: true, value: bridge });
}

/** `window.loadkit` as the mocks a test put there. */
export const mockedLoadkit = (): MockedBridge => window.loadkit as unknown as MockedBridge;
