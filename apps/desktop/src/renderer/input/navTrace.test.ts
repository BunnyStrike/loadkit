import { describe, it, expect, vi } from 'vitest';
import { ROOT_FOCUS_KEY } from '@noriginmedia/norigin-spatial-navigation';
import { NavTrace, type NavTraceDeps, NAV_TRACE_CAP, FOCUS_SETTLE_MS, FOCUS_LABEL_MAX, trailingThrottle, isFocusRingVisible, focusedLabel } from './navTrace';

/** Fake Norigin + DOM. `focus` is what getCurrentFocusKey returns; `existing` is the set of
 *  registered keys; `ring` is whether an `.is-focused` element is on screen. Timers are
 *  captured, not run, so each test decides when `focusAfter` settles. */
function harness(init: { focus?: string | null; existing?: string[]; ring?: boolean } = {}, testChannel?: NavTraceDeps['testChannel']) {
  const state = { focus: init.focus ?? null, existing: new Set(init.existing ?? []), ring: init.ring ?? false, now: 1000, nodeless: [] as string[] };
  const timers: { cb: () => void; ms: number }[] = [];
  const setFocus = vi.fn((k: string) => { state.focus = k; });
  const trace = new NavTrace({
    getCurrentFocusKey: () => state.focus,
    doesFocusableExist: (k) => state.existing.has(k),
    setFocus,
    ringVisible: () => state.ring,
    nodeless: () => state.nodeless,
    now: () => state.now,
    setTimeout: (cb, ms) => { timers.push({ cb, ms }); return timers.length; },
    testChannel,
  });
  const runTimers = () => { const t = timers.splice(0); t.forEach((x) => x.cb()); };
  return { trace, state, timers, setFocus, runTimers };
}

describe('NavTrace — the trail', () => {
  it('records an intent with focus/ring sampled before, and fills focusAfter on a timer past the auto-restore window', () => {
    const { trace, state, timers, runTimers } = harness({ focus: 'tile-a', existing: ['tile-a'], ring: true });
    trace.recordIntent('right');
    expect(trace.list()).toEqual([
      { at: 1000, kind: 'intent', intent: 'right', focusBefore: 'tile-a', ringBefore: true },
    ]);
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(FOCUS_SETTLE_MS);
    expect(FOCUS_SETTLE_MS).toBeGreaterThan(300); // Norigin AUTO_RESTORE_FOCUS_DELAY
    state.focus = 'tile-b'; state.ring = true;
    runTimers();
    expect(trace.list()[0]).toMatchObject({ focusAfter: 'tile-b', ringAfter: true });
  });

  it('records a lost-focus outcome honestly: focusAfter null and ringAfter false', () => {
    const { trace, state, runTimers } = harness({ focus: 'tile-a', ring: true });
    trace.recordIntent('down');
    state.focus = null; state.ring = false;
    runTimers();
    expect(trace.list()[0]).toMatchObject({ focusAfter: null, ringAfter: false });
  });

  it('records route changes once per change, not per render', () => {
    const { trace } = harness({ focus: 'tile-a' });
    trace.setRoute('library');
    trace.setRoute('library');
    trace.setRoute('detail');
    expect(trace.list().map((e) => [e.kind, e.route])).toEqual([['route', 'library'], ['route', 'detail']]);
    expect(trace.focusState().route).toBe('detail');
  });

  it('caps the trail at NAV_TRACE_CAP, dropping the oldest', () => {
    const { trace } = harness();
    for (let i = 0; i < NAV_TRACE_CAP + 5; i++) trace.setRoute(`r${i}`);
    const list = trace.list();
    expect(list).toHaveLength(NAV_TRACE_CAP);
    expect(list[0].route).toBe('r5');
    expect(list[list.length - 1].route).toBe(`r${NAV_TRACE_CAP + 4}`);
  });

  it('list() is a copy — a settle landing later does not mutate what a snapshot already serialised', () => {
    const { trace, state, runTimers } = harness({ focus: 'a' });
    trace.recordIntent('up');
    const before = trace.list();
    state.focus = 'b';
    runTimers();
    expect(before[0].focusAfter).toBeUndefined();
    expect(trace.list()[0].focusAfter).toBe('b');
  });

  it('notifies subscribers on new entries AND on settled outcomes', () => {
    const { trace, runTimers } = harness({ focus: 'a' });
    const cb = vi.fn();
    const unsub = trace.subscribe(cb);
    trace.recordIntent('left');
    expect(cb).toHaveBeenCalledTimes(1);
    runTimers();
    expect(cb).toHaveBeenCalledTimes(2);
    unsub();
    trace.setRoute('x');
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('focusState reports current/exists/ringVisible and the session counters', () => {
    const { trace, state } = harness({ focus: 'ghost', existing: ['tile-a'], ring: false });
    expect(trace.focusState()).toEqual({
      route: null, current: 'ghost', exists: false, ringVisible: false, intents: 0, recoveries: 0,
      nodeless: 0, nodelessSample: [],
    });
    state.nodeless = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(trace.focusState()).toMatchObject({ nodeless: 7, nodelessSample: ['a', 'b', 'c', 'd', 'e'] });
    state.focus = 'tile-a'; state.ring = true;
    trace.recordIntent('right');
    expect(trace.focusState()).toMatchObject({ current: 'tile-a', exists: true, ringVisible: true, intents: 1 });
  });

  it('treats an empty-string focus key as nothing focused', () => {
    const { trace } = harness({ focus: '' });
    expect(trace.focusState().current).toBeNull();
  });
});

describe('NavTrace — recoverFocusIfLost (the safety net)', () => {
  it('does nothing while a selector is visible', () => {
    const { trace, setFocus } = harness({ focus: 'tile-a', existing: ['tile-a'], ring: true });
    expect(trace.recoverFocusIfLost('right')).toBe(false);
    expect(setFocus).not.toHaveBeenCalled();
    expect(trace.list()).toEqual([]);
  });

  it('re-enters through the current key when Norigin still holds a registered one (an invisible container)', () => {
    const { trace, setFocus } = harness({ focus: 'detail-root', existing: ['detail-root'], ring: false });
    expect(trace.recoverFocusIfLost('down')).toBe(true);
    expect(setFocus).toHaveBeenCalledTimes(1);
    expect(setFocus).toHaveBeenCalledWith('detail-root');
    expect(trace.list()[0]).toMatchObject({ kind: 'recover', intent: 'down', target: 'detail-root', focusBefore: 'detail-root', ringBefore: false });
    expect(trace.focusState().recoveries).toBe(1);
  });

  it('escalates to the forced-focus path when re-entering through the held key leaves no ring after the settle window (a childless container)', () => {
    const { trace, setFocus, state, timers, runTimers } = harness({ focus: 'shelf-recent', existing: ['shelf-recent'], ring: false });
    expect(trace.recoverFocusIfLost('up')).toBe(true);
    expect(setFocus).toHaveBeenCalledTimes(1);
    expect(setFocus).toHaveBeenCalledWith('shelf-recent');
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(FOCUS_SETTLE_MS);
    // Norigin's getNextFocusKey(container-with-no-children) returned the container itself.
    state.ring = false;
    runTimers();
    expect(setFocus).toHaveBeenCalledTimes(2);
    expect(setFocus).toHaveBeenLastCalledWith(ROOT_FOCUS_KEY);
    expect(trace.focusState().recoveries).toBe(2);
    expect(trace.list().map((e) => e.target)).toEqual(['shelf-recent', ROOT_FOCUS_KEY]);
  });

  it('does not escalate when the first re-entry drew a selector', () => {
    const { trace, setFocus, state, runTimers } = harness({ focus: 'detail-root', existing: ['detail-root'], ring: false });
    trace.recoverFocusIfLost('down');
    state.ring = true; // delegation reached a real child
    runTimers();
    expect(setFocus).toHaveBeenCalledTimes(1);
    expect(trace.focusState().recoveries).toBe(1);
  });

  it("falls back to Norigin's forced-focus path when nothing is focused", () => {
    const { trace, setFocus } = harness({ focus: null, ring: false });
    expect(trace.recoverFocusIfLost('up')).toBe(true);
    expect(setFocus).toHaveBeenCalledTimes(1);
    expect(setFocus).toHaveBeenCalledWith(ROOT_FOCUS_KEY);
  });

  it('falls back to the forced-focus path when the held key belongs to no component', () => {
    const { trace, setFocus } = harness({ focus: 'unmounted-tile', existing: ['library-root'], ring: false });
    expect(trace.recoverFocusIfLost('left')).toBe(true);
    expect(setFocus).toHaveBeenCalledTimes(1);
    expect(setFocus).toHaveBeenCalledWith(ROOT_FOCUS_KEY);
    expect(trace.list()[0]).toMatchObject({ target: ROOT_FOCUS_KEY, focusBefore: 'unmounted-tile' });
  });

  it.each(['confirm', 'back', 'menu', 'altAction', 'tabNext', 'tabPrev'] as const)(
    'never re-enters focus on a %s press — that would activate something the operator never saw selected',
    (intent) => {
      const { trace, setFocus } = harness({ focus: null, ring: false });
      expect(trace.recoverFocusIfLost(intent)).toBe(false);
      expect(setFocus).not.toHaveBeenCalled();
      expect(trace.focusState().recoveries).toBe(0);
    },
  );
});

describe('trailingThrottle', () => {
  it('coalesces a burst into one trailing call and does not push the deadline back', () => {
    const timers: { cb: () => void; ms: number }[] = [];
    const fn = vi.fn();
    const t = trailingThrottle(fn, 750, { setTimeout: (cb, ms) => { timers.push({ cb, ms }); return 0; } });
    t(); t(); t();
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(750);
    expect(fn).not.toHaveBeenCalled();
    timers[0].cb();
    expect(fn).toHaveBeenCalledTimes(1);
    t();
    expect(timers).toHaveLength(2); // a new window opens after the trailing call ran
  });
});

describe('isFocusRingVisible', () => {
  it('is the presence of any .is-focused element', () => {
    document.body.innerHTML = '<div><button class="focus-ring">a</button></div>';
    expect(isFocusRingVisible(document)).toBe(false);
    document.body.innerHTML = '<div><button class="focus-ring is-focused">a</button></div>';
    expect(isFocusRingVisible(document)).toBe(true);
    document.body.innerHTML = '';
  });
});

describe('focusAfter settles before the next press, not 350ms later', () => {
  // MEASURED ON A STEAM MACHINE (0.1.41 snapshot, 2026-09-08): consecutive D-pad presses came
  // 192–288ms apart — every gap SHORTER than FOCUS_SETTLE_MS (350). So each row's `focusAfter`
  // was sampled only after the NEXT press had already moved focus, and the trail showed
  // impossible interleaved chains (before=2058 → after=2063, then before=2062 → after=2067).
  //
  // That makes the after-column unreadable during exactly the fast D-pad run where the reported
  // "goes down and then springs back up" happens — the trail could not show the bug even if it
  // were there. Finalising the pending entry as soon as the next intent arrives makes each row
  // mean "where focus ended up BEFORE the next press", which is the question being asked of it.
  it('finalises the previous entry when the next intent arrives inside the settle window', () => {
    const { trace, state } = harness({ focus: 'a', existing: ['a', 'b', 'c'], ring: true });
    trace.recordIntent('down');
    state.focus = 'b';            // the press landed
    trace.recordIntent('down');   // next press, BEFORE the 350ms timer has run
    state.focus = 'c';

    expect(trace.list()[0]).toMatchObject({ focusAfter: 'b' }); // not 'c'
  });

  it('does not overwrite an entry that already settled on its own timer', () => {
    const { trace, state, runTimers } = harness({ focus: 'a', existing: ['a', 'b', 'c'], ring: true });
    trace.recordIntent('down');
    state.focus = 'b';
    runTimers();                  // settles honestly as 'b'
    state.focus = 'c';
    trace.recordIntent('down');   // a later press must not rewrite it

    expect(trace.list()[0]).toMatchObject({ focusAfter: 'b' });
  });

  it('still settles the LAST press of a run through the timer', () => {
    const { trace, state, runTimers } = harness({ focus: 'a', existing: ['a', 'b'], ring: true });
    trace.recordIntent('down');
    state.focus = 'b';
    runTimers();
    expect(trace.list()[0]).toMatchObject({ focusAfter: 'b' });
  });
});

describe('NavTrace — the test channel', () => {
  it('reports each recorded entry and each settled outcome as a nav event, and asks for a frame after an intent', () => {
    const testChannel = { emit: vi.fn(), afterNextFrame: vi.fn() };
    const { trace, state, runTimers } = harness({ focus: 'tile-a', ring: true }, testChannel);
    trace.setRoute('library');
    expect(testChannel.emit).toHaveBeenLastCalledWith({ t: 'nav', route: 'library', focus: 'tile-a', ring: true });
    expect(testChannel.afterNextFrame).not.toHaveBeenCalled();
    trace.recordIntent('right');
    expect(testChannel.afterNextFrame).toHaveBeenCalledTimes(1);
    state.focus = 'tile-b';
    runTimers();
    expect(testChannel.emit).toHaveBeenLastCalledWith({ t: 'nav', route: 'library', focus: 'tile-b', ring: true });
  });
});

describe('NavTrace — a channel that is off costs nothing', () => {
  const countRingReads = (testChannel: NavTraceDeps['testChannel']) => {
    const ring = vi.fn(() => true);
    const trace = new NavTrace({
      getCurrentFocusKey: () => 'tile-a', doesFocusableExist: () => true, setFocus: vi.fn(), ringVisible: ring,
      nodeless: () => [], now: () => 1, setTimeout: () => 0, testChannel,
    });
    trace.setRoute('games');
    return { ring, emit: (testChannel as unknown as { emit: ReturnType<typeof vi.fn> }).emit };
  };

  it('does not read the focus ring for an event nobody receives once main has said there is no channel', () => {
    // The trail's own ringBefore read is the one that remains.
    const off = countRingReads({ emit: vi.fn(), afterNextFrame: vi.fn(), isOn: () => false, isOff: () => true });
    expect(off.ring).toHaveBeenCalledTimes(1);
    expect(off.emit).not.toHaveBeenCalled();
  });

  it('still reports while main\'s answer is pending, and while the channel is on', () => {
    const pending = countRingReads({ emit: vi.fn(), afterNextFrame: vi.fn(), isOn: () => false, isOff: () => false });
    expect(pending.ring).toHaveBeenCalledTimes(2);
    expect(pending.emit).toHaveBeenCalledWith({ t: 'nav', route: 'games', focus: 'tile-a', ring: true });
    const on = countRingReads({ emit: vi.fn(), afterNextFrame: vi.fn(), isOn: () => true, isOff: () => false });
    expect(on.ring).toHaveBeenCalledTimes(2);
  });
});

describe('NavTrace — the focused label', () => {
  const labelled = (on: boolean | undefined) => {
    const testChannel = { emit: vi.fn(), afterNextFrame: vi.fn(), ...(on === undefined ? {} : { isOn: () => on }) };
    const read = vi.fn(() => 'Half-Life');
    const state = { focus: 'sn:focusable-item-3' as string | null, now: 1 };
    const trace = new NavTrace({
      getCurrentFocusKey: () => state.focus, doesFocusableExist: () => true, setFocus: vi.fn(), ringVisible: () => true,
      nodeless: () => [], now: () => state.now, setTimeout: () => 0, testChannel, focusLabel: read,
    });
    return { trace, testChannel, read };
  };

  it('is reported on nav events only while the test channel is on', () => {
    const on = labelled(true);
    on.trace.setRoute('games');
    expect(on.testChannel.emit).toHaveBeenLastCalledWith({ t: 'nav', route: 'games', focus: 'sn:focusable-item-3', ring: true, label: 'Half-Life' });

    for (const off of [labelled(false), labelled(undefined)]) {
      off.trace.setRoute('games');
      expect(off.testChannel.emit).toHaveBeenLastCalledWith({ t: 'nav', route: 'games', focus: 'sn:focusable-item-3', ring: true });
      expect(off.read).not.toHaveBeenCalled();
    }
  });

  it('focusedLabel: aria-label, then title, then text; collapsed and capped; null with nothing focused', () => {
    document.body.innerHTML = '';
    expect(focusedLabel()).toBeNull();
    document.body.innerHTML = '<button class="is-focused" aria-label="Play" title="t">ignored</button>';
    expect(focusedLabel()).toBe('Play');
    document.body.innerHTML = '<button class="is-focused" title="Tile title">ignored</button>';
    expect(focusedLabel()).toBe('Tile title');
    document.body.innerHTML = `<button class="is-focused"><span>Steam</span>\n  <b>Half-Life</b> ${'x'.repeat(200)}</button>`;
    const label = focusedLabel()!;
    expect(label.startsWith('Steam Half-Life xxx')).toBe(true);
    expect(label).toHaveLength(FOCUS_LABEL_MAX);
    document.body.innerHTML = '<button class="is-focused">  </button>';
    expect(focusedLabel()).toBeNull();
  });
});
