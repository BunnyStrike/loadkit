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
 * Minimal native application menu, shown ONLY when the window is windowed (desktop). Fullscreen
 * Game Mode / big-picture presentation stays chromeless — `Menu.setApplicationMenu(null)` — since
 * a menu bar has no pointer to drive it there and breaks the full-bleed presentation (see the
 * comment above the existing `Menu.setApplicationMenu(null)` call in index.ts).
 *
 * Deliberately minimal (Quit / reload+Big-Picture / site link), not a full File/Edit bar — this
 * app's own UI is the primary navigation surface; the native menu just covers the handful of
 * things a windowed desktop user reasonably expects from an app menu (quit, reload, a way back to
 * the couch presentation, a link to the site).
 */
export function buildAppMenuTemplate(windowed: boolean, callbacks: AppMenuCallbacks): MenuItemConstructorOptions[] | null {
  if (!windowed) return null;
  const { onBigPicture, onOpenSite } = callbacks;
  return [
    {
      label: 'Loadkit',
      submenu: [
        { role: 'quit' },
      ],
    },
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
