import type { ReactNode } from 'react';
import type { ModAbout, ModDevice, ModView } from '@shared/mods';
import { KEYBOARD_MOUSE_NOTE } from '../../lib/modCopy';
import { NOT_AVAILABLE_HERE } from '../../lib/modTile';
import { FocusButton } from '../FocusButton';

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-sm2 border border-line bg-surface p-4">
      <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">{title}</h2>
      <div className="mt-2 text-[0.9em] text-fg">{children}</div>
    </section>
  );
}

/** What the mod needs, and whether this device has it. */
export function NeedsCard({ halfLife, supported }: { halfLife: boolean; supported: boolean }) {
  return (
    <Card title="Needs">
      <p>Half-Life, your own copy.</p>
      <p className="mt-1 text-muted">
        {halfLife ? 'Half-Life is installed on this device.' : 'Half-Life is not installed on this device.'}
        {supported ? '' : ` ${NOT_AVAILABLE_HERE}.`}
      </p>
    </Card>
  );
}

/** Where the mod is installed. Only this device's row can install it: the others install it themselves. */
export function DevicesCard({ devices, modId, hereInstalled, hereCanInstall, hereReason, onInstallHere, installKey }: {
  /** Null while they are being read. */
  devices: ModDevice[] | null;
  modId: string;
  hereInstalled: boolean;
  hereCanInstall: boolean;
  /** Why this device cannot install it, when it cannot ("Needs Half-Life", "Not available on this device yet"). */
  hereReason?: string;
  onInstallHere(): void;
  installKey: string;
}) {
  const others = (devices ?? []).filter((d) => !d.thisDevice);
  const known = (devices ?? []).find((d) => d.thisDevice);
  return (
    <Card title="Your devices">
      <ul className="space-y-2">
        <li className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{known?.deviceName ?? 'This device'}</span>
          <span className="text-muted">· this device ·</span>
          <span>{hereInstalled ? 'Installed' : 'Not installed'}</span>
          {!hereInstalled && hereCanInstall && <FocusButton focusKey={installKey} variant="secondary" scrollOnFocus hoverFocus onPress={onInstallHere}>Install here</FocusButton>}
          {!hereInstalled && !hereCanInstall && hereReason && <span className="text-muted">{hereReason}</span>}
        </li>
        {others.map((device) => (
          <li key={device.deviceId} className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{device.deviceName}</span>
            <span>{device.mods.some((m) => m.modId === modId) ? 'Installed' : 'Not installed'}</span>
            {!device.mods.some((m) => m.modId === modId) && <span className="text-muted">Install it on that device.</span>}
          </li>
        ))}
      </ul>
      {devices === null && <p className="mt-2 text-muted">Looking for your other devices…</p>}
      {devices !== null && others.length === 0 && <p className="mt-2 text-muted">Other devices appear here once you sign in on them.</p>}
    </Card>
  );
}

/** Credits and where to read more. */
export function MadeByCard({ about, onOpenSource, sourceKey }: { about?: ModAbout; onOpenSource(): void; sourceKey: string }) {
  return (
    <Card title="Made by">
      {about && about.authors.length > 0 ? <p>{[about.authors.join(', '), about.year].filter(Boolean).join(' · ')}</p> : <p className="text-muted">The author is not listed.</p>}
      {about?.summary && <p className="mt-1 text-muted">{about.summary}</p>}
      <div className="mt-2"><FocusButton focusKey={sourceKey} variant="secondary" scrollOnFocus hoverFocus onPress={onOpenSource}>Source page</FocusButton></div>
    </Card>
  );
}

/** How Loadkit starts this mod: the window, in words. */
export function displaySentence(view: ModView | undefined): string {
  const display = view?.display;
  if (!display) return 'Loadkit starts it at your screen’s own size.';
  return `Loadkit starts it in a ${display.aspect} window at most ${display.maxHeight} pixels tall${display.restoreAfterExit ? ', and puts your screen back when you quit' : ''}.`;
}

/** How the mod is played: with the controller, or not. */
export function controllerSentence(view: ModView | undefined): string {
  if (view?.input === 'keyboard-mouse') return KEYBOARD_MOUSE_NOTE;
  if (view?.input === 'gamepad') return 'Works with a controller. Loadkit keeps it a controller while the mod runs.';
  return 'Loadkit keeps your controller a controller while the mod runs.';
}

/** What Loadkit did for this mod on this device. */
export function SetUpCard({ view }: { view: ModView | undefined }) {
  if (view?.status !== 'installed') {
    return <Card title="What Loadkit set up"><p className="text-muted">Nothing yet. Loadkit sets this up when you install the mod.</p></Card>;
  }
  return (
    <Card title="What Loadkit set up">
      <ul className="list-disc space-y-1 pl-5">
        <li>{displaySentence(view)}</li>
        <li>{controllerSentence(view)}</li>
        <li>Your saves stay in place when you update or remove it.</li>
        <li>{view.inSteam ? 'It has its own tile in Steam.' : 'It has no Steam tile yet.'}</li>
      </ul>
    </Card>
  );
}
