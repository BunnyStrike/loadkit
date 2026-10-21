import type { StatusTone } from '@novalite/rig-ui';
import type { AppInfo, DisplayMode, InputModality, PlatformInfo } from '@shared/types';

export type DeviceSentence = { tone: StatusTone; text: string };

function deviceName(p: PlatformInfo): string {
  switch (p.deviceClass) {
    case 'steamdeck-lcd': return 'Steam Deck LCD';
    case 'steamdeck-oled': return 'Steam Deck OLED';
    case 'steam-machine': return 'Steam Machine';
    case 'bazzite-desktop': return 'Bazzite desktop PC';
    case 'generic-linux': return 'Linux PC';
    case 'generic-desktop':
      return p.os === 'macos' ? 'Mac' : p.os === 'windows' ? 'Windows PC' : 'Desktop PC';
  }
}

const OS_NAME = { macos: 'macOS', windows: 'Windows', linux: 'Linux' } as const;

function updateSentence(app: AppInfo): DeviceSentence {
  const u = app.updateStatus;
  switch (u.kind) {
    case 'ready': return { tone: 'warn', text: `Loadkit ${u.version} is ready to install` };
    case 'downloading': return { tone: 'info', text: `Downloading Loadkit ${u.version}` };
    case 'available-manual': return { tone: 'warn', text: `Loadkit ${u.version} is available to download` };
    case 'just-updated': return { tone: 'success', text: `Loadkit was just updated to ${u.version}` };
    default: break;
  }
  if (app.lastCheck.state === 'failed') return { tone: 'warn', text: `Loadkit ${app.version}. Could not check for updates` };
  return { tone: 'success', text: `Loadkit ${app.version} is up to date` };
}

/** Plain-language lines for "This device": no raw booleans, one fact per line. */
export function deviceSentences(
  p: PlatformInfo,
  ctx: { modality: InputModality; mode: DisplayMode; app: AppInfo },
): DeviceSentence[] {
  const out: DeviceSentence[] = [
    { tone: 'success', text: `${deviceName(p)} running ${OS_NAME[p.os]}` },
    p.isGameMode
      ? { tone: 'success', text: 'In Game Mode' }
      : { tone: 'neutral', text: 'Running on the desktop' },
    ctx.modality === 'gamepad'
      ? { tone: 'success', text: 'Controller working' }
      : { tone: 'neutral', text: 'Using mouse and keyboard right now' },
    updateSentence(ctx.app),
  ];
  return out;
}

/** Why "Auto" picked the layout it did; mirrors resolveDisplayMode's order. */
export function layoutReason(p: PlatformInfo, screen: { width: number }): string {
  if (p.isGameMode) {
    const size = screen.width >= 3840 ? 'a 4K screen' : 'this screen';
    return `Auto picked TV because Loadkit is running in Game Mode on ${size}.`;
  }
  if (p.isSteamDeck) return 'Auto picked Handheld because this is a Steam Deck.';
  if (screen.width <= 900) return 'Auto picked Handheld because this screen is small.';
  if (p.deviceClass !== 'generic-desktop' && screen.width >= 2560) return 'Auto picked TV because this is a very large screen.';
  return 'Auto picked Desktop because this is a regular computer screen.';
}
