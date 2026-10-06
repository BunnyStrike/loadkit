import { useAtomValue } from 'jotai';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { CAPPED, RigReadoutCard, VerdictChip, formatFps, verdictFor } from '@novalite/rig-ui';
import { toReadoutState } from './RigReadout';
import { MotionArt } from './MotionArt';
import { heroArtKind } from './GameHero';
import { displayModeAtom } from '../input/inputMode';
import { useRigResults } from '../lib/useRigResults';
import { formatLastPlayed } from '../lib/lastPlayed';
import { STORE_LABEL, gameArt } from '../lib/gameDisplay';
import type { RecentGame } from '../lib/useHomeGames';
import { useLaunchHint, type LaunchOutcome } from '../lib/useLaunchHint';

/** Home's initial focus when there's a game to continue: one press of A resumes it. */
export const HOME_RESUME_FOCUS_KEY = 'home-resume';

const PlayIcon = (
  <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
    <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
  </svg>
);

function ResumeButton({ onPress, large }: { onPress: () => void; large: boolean }) {
  const { ref, focused } = useFocusable({ focusKey: HOME_RESUME_FOCUS_KEY, onEnterPress: onPress });
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} type="button" data-focusable="true" onClick={onPress}
      className={`focus-ring flex shrink-0 items-center gap-2.5 rounded-sm2 bg-accent font-semibold text-accent-ink
        ${large ? 'px-7 py-3 text-[1.1em]' : 'px-5 py-2.5 text-[1em]'} ${focused ? 'is-focused' : ''}`}>
      {PlayIcon}
      Resume
    </button>
  );
}

/**
 * "Continue playing": the most recently launched game, with exactly one action.
 *
 * Home had a banner before and removed it on 2026-09-04 because its Open/Details buttons
 * duplicated what pressing a tile already does, and it took space from tiles. This one earns
 * its place differently: a single Resume, focused when LoadKit opens so one press of A starts
 * the game (the tile below still opens its page), plus what a tile can't show: when it was last
 * played and how it runs on this rig. On handheld it collapses to a slim bar to keep the tiles.
 */
export function HomeHero({ game, onResume }: { game: RecentGame; onResume: (g: RecentGame) => Promise<LaunchOutcome> | void }) {
  const slim = useAtomValue(displayModeAtom) === 'handheld';
  const { installed } = game.entry;
  const art = gameArt(game.entry);
  const wide = heroArtKind(art);
  const res = useRigResults(game.entry.game?.id);
  const measured = res?.status === 'ok' ? res.result : null;
  const eyebrow = ['Continue playing', formatLastPlayed(game.at) && `Last played ${formatLastPlayed(game.at)}`, STORE_LABEL[installed.store]]
    .filter(Boolean).join(' · ');
  // The same one line the Games tile shows: "Couldn't launch", or that a fix could not be applied.
  const { hint, run } = useLaunchHint();
  const resume = () => run(() => onResume(game));
  const hintLine = hint ? <div role="status" className="mt-1.5 truncate text-[0.72em] text-fg-2">{hint}</div> : null;

  return (
    <section aria-label="Continue playing" data-testid="home-hero"
      className={`relative isolate mx-shell mb-8 overflow-hidden rounded-tile border border-line ${slim ? 'mt-4' : 'mt-5'}`}
      style={slim ? undefined : { height: 'clamp(15em, 34vh, 21em)' }}>
      <div className="absolute inset-0 -z-10">
        <MotionArt name={installed.name} art={art} kind={wide ?? 'hero-wide'} active={Boolean(wide)} className="h-full w-full" />
        <div aria-hidden className="absolute inset-0 bg-gradient-to-r from-[rgba(10,12,15,0.9)] via-[rgba(10,12,15,0.5)] to-transparent" />
      </div>
      {slim ? (
        <div className="flex items-center gap-4 px-[1.2em] py-[0.9em]">
          <div className="min-w-0 flex-1">
            <div className="truncate font-mono text-[0.68em] uppercase tracking-[0.16em] text-fg-2">{eyebrow}</div>
            <h1 className="mt-1 truncate font-display text-[1.6em] font-bold leading-tight text-fg">{installed.name}</h1>
            {hintLine}
          </div>
          {measured ? (
            // A capped result measures the display: rig-ui's neutral Capped tone and a floor, as on the card.
            <VerdictChip verdict={measured.frameCapHz != null
              ? { ...CAPPED, label: `at least ${formatFps(measured.fpsAvg)} fps` }
              : { ...verdictFor(measured.fpsAvg), label: `${formatFps(measured.fpsAvg)} fps` }} />
          ) : null}
          <ResumeButton onPress={resume} large={false} />
        </div>
      ) : (
        <>
          <div className="flex h-full max-w-[44em] flex-col justify-between p-[2.2em]">
            <div>
              <div className="font-mono text-[0.7em] uppercase tracking-[0.16em] text-fg-2">{eyebrow}</div>
              <h1 className="mt-3 font-display text-[3.4em] font-bold leading-[0.95] text-fg [text-wrap:balance]">{installed.name}</h1>
            </div>
            <div><ResumeButton onPress={resume} large />{hintLine}</div>
          </div>
          {/* The design system's readout in its compact form: the same numbers, caveats and
              source line as the game's page. Only when measured: nothing beats a guess. */}
          {measured ? (
            <RigReadoutCard title="On this rig" variant="compact" state={toReadoutState(res)}
              className="absolute bottom-[1.6em] right-[1.6em] w-[19em] bg-[rgba(10,12,15,0.78)]! backdrop-blur-md" />
          ) : null}
        </>
      )}
    </section>
  );
}
