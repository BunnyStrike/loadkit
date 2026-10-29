import {
  ROOT_FOCUS_KEY, SpatialNavigation, doesFocusableExist, getCurrentFocusKey, setFocus,
} from '@noriginmedia/norigin-spatial-navigation';
import type { NavIntent, NavTraceEntry, NavFocusState } from '@shared/types';
import { rendererTestChannel, type RendererTestChannel } from './testChannel';

/** How many trail entries the snapshot keeps. Enough to see the whole sequence that led to a
 *  lost selector (a handful of presses, a route change, the press that went nowhere) without
 *  the file growing without bound. */
export const NAV_TRACE_CAP = 40;

/** When `focusAfter` is sampled, relative to the press. Deliberately PAST Norigin's
 *  AUTO_RESTORE_FOCUS_DELAY (300ms, `norigin-spatial-navigation-core`): when the focused
 *  element unmounts, Norigin restores focus to its parent on a 300ms debounce, and sampling
 *  before that lands would record the transient "nothing focused" state as the outcome of the
 *  press when the library was about to fix it on its own. */
export const FOCUS_SETTLE_MS = 350;

const DIRECTION_INTENTS: ReadonlySet<NavIntent> = new Set<NavIntent>(['up', 'down', 'left', 'right']);

export interface NavTraceDeps {
  getCurrentFocusKey(): string | null | undefined;
  doesFocusableExist(focusKey: string): boolean;
  setFocus(focusKey: string): void;
  /** Whether ANY element on screen currently carries the `.is-focused` class — the visible
   *  selector. This is deliberately a DOM read, not a Norigin read: Norigin can hold a focus key
   *  that names a container (an empty screen root, a shelf) or a key no component has, and in
   *  both states its own API says "something is focused" while the operator sees nothing. */
  ringVisible(): boolean;
  /** Keys of registered focusables that have NO DOM node — see `nodelessFocusableKeys`. */
  nodeless(): string[];
  now(): number;
  setTimeout(cb: () => void, ms: number): unknown;
  /** Report-only on-device test channel; see testChannel.ts. Absent in unit tests. */
  testChannel?: RendererTestChannel;
  /** What the focused element says it is (see `focusedLabel`); read only while the test channel is on. */
  focusLabel?(): string | null;
}

/**
 * The renderer's navigation trail + focus-loss safety net, both feeding the diagnostics
 * snapshot (`nav` block — see DiagnosticsSnapshot in shared/types.ts).
 *
 * WHY THIS EXISTS (2026-09-04, Loadkit 0.1.19 on a Steam Machine): "I lose the nav selector
 * and it disappears until I use mouse mode to select something." Norigin has exactly one
 * behaviour for a D-pad press when nothing is focused: `smartNavigate` aborts (no `forceFocus`
 * container, so nothing to navigate from), and it stays that way until something calls
 * `setFocus` — which in this app only a mouse hover (`useHoverFocus`) does. There are several
 * ways to reach that state (a focused element unmounting with no registered parent, a screen
 * root delegating to zero focusable children, a container key whose FocusProvider changed
 * underneath its children) and the code alone cannot say which one the operator hit. The trail
 * records, per press, what was focused before and 350ms after, so the snapshot answers it.
 *
 * The safety net (`recoverFocusIfLost`) is deliberately narrow: only a DIRECTION intent, and
 * only when no `.is-focused` element exists anywhere on screen. Re-entering focus on a
 * confirm/back press would fire `onEnterPress` on a component the operator never saw selected.
 */
export class NavTrace {
  private entries: NavTraceEntry[] = [];
  private listeners = new Set<() => void>();
  private route: string | null = null;
  private intents = 0;
  private recoveries = 0;

  constructor(private readonly deps: NavTraceDeps) {}

  /** Records a route change as its own entry so the trail shows "pressed A, route became
   *  detail, focus went from tile X to null" as three legible lines. */
  setRoute(name: string): void {
    if (name === this.route) return;
    this.route = name;
    this.push({ kind: 'route', route: name });
  }

  /** The most recent intent entry whose `focusAfter` has not been filled in yet. Held so the
   *  NEXT press can settle it — see `settlePending`. */
  private pending: NavTraceEntry | null = null;

  /**
   * Fills in a still-pending entry's outcome with the focus as it stands RIGHT NOW.
   *
   * Called from two places: the settle timer (the last press of a run), and the arrival of the
   * next intent (every other press). The second is what makes the trail readable — measured on
   * a Steam Machine, consecutive D-pad presses arrive 192–288ms apart while FOCUS_SETTLE_MS is
   * 350, so waiting for the timer sampled `focusAfter` only AFTER the next press had already
   * moved focus. Every row in a fast run described a state one or two presses into the future,
   * which is why the trail showed chains that cannot happen (before=2058 → after=2063 followed
   * by before=2062 → after=2067).
   *
   * Idempotent: an entry that already settled on its own timer is left alone, so a later press
   * can never rewrite an honestly-recorded outcome.
   */
  private settlePending(): void {
    const entry = this.pending;
    if (!entry) return;
    this.pending = null;
    entry.focusAfter = this.current();
    entry.ringAfter = this.deps.ringVisible();
    this.emit();
  }

  recordIntent(intent: NavIntent): void {
    // Settle the PREVIOUS press against the focus this one is starting from, before this press
    // gets a chance to move it.
    this.settlePending();
    this.intents += 1;
    const entry = this.push({ kind: 'intent', intent });
    this.pending = entry;
    this.deps.testChannel?.afterNextFrame();
    this.deps.setTimeout(() => {
      if (this.pending !== entry) return; // already settled by the next press
      this.settlePending();
    }, FOCUS_SETTLE_MS);
  }

  /**
   * The safety net. Returns true when it re-entered focus (and recorded a `recover` entry), so
   * the caller can decide whether the press that triggered it should also navigate. Called
   * BEFORE the intent is forwarded, so a press with nothing selected brings the selector back
   * instead of being swallowed silently.
   *
   * Two recoverable states, resolved through Norigin's own APIs rather than by guessing keys:
   * - Norigin holds a key that still exists (a container, or a leaf whose ring isn't rendered):
   *   `setFocus(thatKey)` re-runs delegation (`getNextFocusKey`), which walks down to a real
   *   child by last-focused/preferred/geometry.
   * - Norigin holds nothing, or a key no component has: `setFocus(ROOT_FOCUS_KEY)` takes the
   *   library's forced-focus path, which picks the top-left-most container flagged
   *   `forceFocus` — every screen root in this app sets that flag for exactly this reason.
   */
  recoverFocusIfLost(intent: NavIntent): boolean {
    if (!DIRECTION_INTENTS.has(intent)) return false;
    if (this.deps.ringVisible()) return false;
    const key = this.current();
    const target = key && this.deps.doesFocusableExist(key) ? key : ROOT_FOCUS_KEY;
    this.recoveries += 1;
    this.push({ kind: 'recover', intent, target });
    this.deps.setFocus(target);
    // Stage two. Re-entering through a registered key is a no-op when that key is a container
    // with no focusable children — Norigin's getNextFocusKey returns the container itself and
    // the ring stays hidden. Measured (0.1.20 trail): 17 recoveries via `shelf-recent`, an
    // empty shelf, every one landing back on it. So if the selector is still not drawn once the
    // settle window has passed, take the forced-focus path, which restarts delegation from the
    // screen root instead of from the dead container.
    if (target !== ROOT_FOCUS_KEY) {
      this.deps.setTimeout(() => {
        if (this.deps.ringVisible()) return;
        this.recoveries += 1;
        this.push({ kind: 'recover', intent, target: ROOT_FOCUS_KEY });
        this.deps.setFocus(ROOT_FOCUS_KEY);
      }, FOCUS_SETTLE_MS);
    }
    return true;
  }

  focusState(): NavFocusState {
    const current = this.current();
    const nodeless = this.deps.nodeless();
    return {
      route: this.route,
      current,
      exists: current !== null && this.deps.doesFocusableExist(current),
      ringVisible: this.deps.ringVisible(),
      intents: this.intents,
      recoveries: this.recoveries,
      nodeless: nodeless.length,
      nodelessSample: nodeless.slice(0, 5),
    };
  }

  /** Oldest first. A copy — the snapshot writer serialises it after this returns, and the
   *  settle timers above mutate entries in place. */
  list(): NavTraceEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  /** Fires on every new entry and on every settled `focusAfter`, so a snapshot written from the
   *  callback carries the outcome of the press, not just the press. */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private current(): string | null {
    const k = this.deps.getCurrentFocusKey();
    return typeof k === 'string' && k.length > 0 ? k : null;
  }

  private push(partial: Omit<NavTraceEntry, 'at' | 'focusBefore' | 'ringBefore'>): NavTraceEntry {
    const entry: NavTraceEntry = {
      at: this.deps.now(),
      focusBefore: this.current(),
      ringBefore: this.deps.ringVisible(),
      ...partial,
    };
    this.entries.push(entry);
    if (this.entries.length > NAV_TRACE_CAP) this.entries.splice(0, this.entries.length - NAV_TRACE_CAP);
    this.emit();
    return entry;
  }

  private emit(): void {
    const channel = this.deps.testChannel;
    // Once main has said there is no channel, the event (and the ring read it carries) goes nowhere: skip both.
    if (channel && !channel.isOff?.()) {
      // The label is a DOM read, so it is skipped unless a test run is listening.
      const label = channel.isOn?.() ? this.deps.focusLabel?.() : null;
      channel.emit({ t: 'nav', route: this.route, focus: this.current(), ring: this.deps.ringVisible(), ...(label ? { label } : {}) });
    }
    for (const cb of this.listeners) cb();
  }
}

/**
 * Trailing throttle: the first call schedules `fn` after `ms`; calls during the wait are
 * coalesced into that one run (they do NOT push it back — a debounce would never fire under a
 * held D-pad's 120ms repeats). Used so a burst of presses costs one snapshot write, and that
 * write lands after FOCUS_SETTLE_MS has filled in `focusAfter`.
 */
export function trailingThrottle(fn: () => void, ms: number, timers: {
  setTimeout(cb: () => void, ms: number): unknown;
} = globalThis): () => void {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    timers.setTimeout(() => { pending = false; fn(); }, ms);
  };
}

/** `.is-focused` is what every focusable in this app renders while Norigin says it is focused
 *  (tiles, nav buttons, actions, keyboard keys, the search field — see tokens.css). */
/** Whether anything is FOCUSED — the presence of the class, not whether a ring is painted.
 *  Since 2026-09-09 those are different questions: tokens.css draws the couch selector only when
 *  `<html data-pointer>` is `idle`, so on a desktop the class is present and no ring is drawn.
 *  The distinction is deliberate and this is the conservative side of it: `recoverFocusIfLost`
 *  must not re-enter focus just because a pointer session is not painting a selector. Read a
 *  `ringVisible: true` in a diagnostics trail as "something is focused", not "the operator can
 *  see it". */
export function isFocusRingVisible(doc: Document = document): boolean {
  return doc.querySelector('.is-focused') !== null;
}

export const FOCUS_LABEL_MAX = 80;

/** The focused (`.is-focused`) element's aria-label, else its title, else its text, whitespace-collapsed and capped; null with no such element. */
export function focusedLabel(doc: Document = document): string | null {
  const el = doc.querySelector('.is-focused');
  if (!el) return null;
  const raw = el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '';
  const label = raw.replace(/\s+/g, ' ').trim().slice(0, FOCUS_LABEL_MAX);
  return label === '' ? null : label;
}

/**
 * Keys of every registered Norigin focusable whose `node` is missing — a component that called
 * `useFocusable` and then did not render the element its `ref` was for. Norigin itself warns
 * about this at registration ("may cause lost focus"), and it is exactly what it does: such a
 * focusable has layout (0,0), sits "above" every real element for UP/LEFT, and draws no ring.
 * Two real instances so far (an empty Shelf; the Games tile's manual-only Remove button), both
 * found by trail-reading on hardware. This turns that into a number in the snapshot and a test
 * assertion, so the next one is caught before it ships. Reads a private field of the singleton;
 * the shape is checked defensively and a mismatch reports nothing rather than throwing.
 */
export function nodelessFocusableKeys(): string[] {
  const registry = (SpatialNavigation as unknown as { focusableComponents?: unknown }).focusableComponents;
  if (!registry || typeof registry !== 'object') return [];
  const out: string[] = [];
  for (const [key, comp] of Object.entries(registry as Record<string, { node?: unknown }>)) {
    if (key === ROOT_FOCUS_KEY) continue;
    if (!comp || comp.node === null || comp.node === undefined) out.push(key);
  }
  return out;
}

/** The one instance the app uses, wired to the real Norigin singleton and the real DOM. */
export const navTrace = new NavTrace({
  getCurrentFocusKey,
  doesFocusableExist,
  setFocus: (k) => { setFocus(k); },
  ringVisible: () => isFocusRingVisible(),
  nodeless: nodelessFocusableKeys,
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  testChannel: rendererTestChannel(),
  focusLabel: () => focusedLabel(),
});
