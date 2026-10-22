import { forwardRef } from 'react';
import type { ReactNode } from 'react';

/**
 * The root every route screen mounts inside — the one place that decides how a screen sits in
 * the window.
 *
 * WHY THIS EXISTS: six roots across four screens (Settings, Minecraft ×3, RecipeView,
 * Benchmark) each independently reached for `max-w-*` and each forgot `mx-auto`, so every one
 * rendered as a narrow column glued to the left edge of a wide window — on a 3840px display
 * that is a ~530px column beside ~85% empty space. Two more (Login, Account) reached for
 * `mx-auto` and forgot `app-shell`/`px-shell`. Eight roots, eight chances to get it wrong, and
 * the codebase got it wrong six times. Capping width and centring are the same decision, so
 * one component makes them — and `Screen.test.tsx` fails if any variant ever caps without
 * centring again.
 *
 * SCOPE: this is the LAYOUT half of the `<Screen>` primitive specced in the loadkit board's
 * "Controls-aware building blocks" ticket. The FOCUS half — registering the root with Norigin
 * (`trackChildren`, `saveLastFocusedChild`, `forceFocus`), providing the registered focus key
 * so a string literal is impossible by construction, and calling `setFocus(initialFocus)` on
 * mount — belongs to that ticket and is deliberately NOT here. Extend this component when it
 * lands; do not write a second one.
 *
 * NOT here either: scroll padding under the header. `.app-root` is `flex flex-col` with
 * `TopBar` as a `shrink-0` child and `<main data-scroll-viewport>` as `flex-1 overflow-y-auto`,
 * so the header is a SIBLING of the scroller, not an overlay — content never slides beneath it.
 * (This was reported as a defect on first inspection and withdrawn on reading the tree; the
 * `sticky top-0` on `TopBar` is vestigial on a flex child that never scrolls, but harmless.)
 */
export interface ScreenProps {
  /** How the screen sits horizontally.
   *  - `bleed`: no max-width, no horizontal padding. For screens that paint a full-bleed
   *    backdrop or hero, or lay out horizontal shelves — Library, Games, Detail. `Shelf`
   *    applies its own `px-shell` INSIDE the scroll track and pairs it with an edge-fade
   *    `mask-image` sized to `--pad-shell`; wrapping that in a padded, capped container breaks
   *    the bleed and misaligns the mask against the padding it was measured from.
   *  - `reading`: a comfortable prose/settings column, centred.
   *  - `narrow`: a single form, centred.
   *  - `sheet`: a wide centred modal-style sheet (~60em), e.g. the pre-launch sheet. */
  width?: 'bleed' | 'reading' | 'narrow' | 'sheet';
  /** `center` centres the content vertically in the viewport. For short screens (a sign-in
   *  form, the first-run usage notice) that otherwise sit at the top of a tall window above a
   *  large empty area. */
  align?: 'top' | 'center';
  className?: string;
  children: ReactNode;
}

const WIDTH_CLASSES: Record<NonNullable<ScreenProps['width']>, string> = {
  // No max-width, no mx-auto and deliberately no px-shell — see the `bleed` note above.
  bleed: '',
  reading: 'mx-auto max-w-3xl px-shell',
  narrow: 'mx-auto max-w-sm px-shell',
  sheet: 'mx-auto max-w-[60em] px-shell',
};

export const Screen = forwardRef<HTMLDivElement, ScreenProps>(function Screen(
  { width = 'reading', align = 'top', className, children }, ref,
) {
  // `flex flex-col` unconditionally so `align` only has to add `justify-center`: a screen that
  // centres and one that does not then differ by exactly one class, rather than by a layout
  // mode. `min-h-full` is what gives `justify-center` a box tall enough to centre within.
  const classes = [
    'app-shell screen-in flex min-h-full flex-col pt-7',
    WIDTH_CLASSES[width],
    align === 'center' ? 'justify-center' : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  return <div ref={ref} className={classes}>{children}</div>;
});
