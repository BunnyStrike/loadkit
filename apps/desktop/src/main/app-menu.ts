import type { MenuItemConstructorOptions } from 'electron';

/** The two actions the minimal menu can trigger, wired by the caller (index.ts) so this module
 *  never imports Electron's `shell`/BrowserWindow or reaches into the setPresentation IPC path
 *  itself — keeping `buildAppMenuTemplate` pure and unit-testable without mocking Electron. */
export interface AppMenuCallbacks {
  /** Flip Presentation to 'big-picture' (persist + setFullScreen) — same effect as toggling it
   *  from the renderer's own Presentation control. */
  onBigPicture: () => void;
  /** Open the marketing site in the OS default browser. */
  onOpenSite: () => void;
}

/**
 * Native desktop commands. macOS needs the Edit roles for Cmd+C/V/X/A and undo/redo,
 * including in fullscreen: its menu lives in the system menu bar, outside our content.
 * Linux/Windows fullscreen stays chromeless for controller-driven Game Mode.
 */
export function buildAppMenuTemplate(
  windowed: boolean,
  callbacks: AppMenuCallbacks,
  platform: NodeJS.Platform = process.platform,
): MenuItemConstructorOptions[] | null {
  if (!windowed && platform !== 'darwin') return null;
  const { onBigPicture, onOpenSite } = callbacks;
  return [
    {
      label: 'Loadkit',
      submenu: [
        { role: 'quit' },
      ],
    },
    { label: 'Edit', role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { label: 'Big Picture', click: onBigPicture },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Loadkit site', click: onOpenSite },
      ],
    },
  ];
}
